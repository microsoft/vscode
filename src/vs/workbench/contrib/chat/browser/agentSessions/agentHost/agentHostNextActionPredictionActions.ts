/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveElement } from '../../../../../../base/browser/dom.js';
import { status } from '../../../../../../base/browser/ui/aria/aria.js';
import { HoverPosition } from '../../../../../../base/browser/ui/hover/hoverWidget.js';
import { disposableTimeout } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../../../base/common/keyCodes.js';
import { localize, localize2 } from '../../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IProgressService, ProgressLocation } from '../../../../../../platform/progress/common/progress.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { IChatInputSuggestionService, NextActionPredictionEnabledSettingId, NextActionPredictionSuggestCommandId, NextActionPredictionSuggestOnRequestSettingId } from '../../../common/sessionObserver/chatSessionObserver.js';
import type { IChatExecuteActionContext } from '../../actions/chatExecuteActions.js';
import { IChatWidgetService } from '../../chat.js';

const category = localize2('nextActionPrediction.category', "Next Action Prediction");

registerAction2(class OpenNextActionPredictionSettingsAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.openSettings',
			title: localize2('nextActionPrediction.openSettings', "Open Settings"),
			category,
			// Listed in the Command Palette only once Next Action Prediction is turned on.
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.equals(`config.${NextActionPredictionEnabledSettingId}`, true)),
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		// Every Next Action Prediction setting is advanced, which the settings editor shows only under an advanced tag filter.
		return accessor.get(ICommandService).executeCommand('workbench.action.openSettings', `@tag:advanced @id:${NextActionPredictionEnabledSettingId},chat.nextActionPrediction.*`);
	}
});

const canSuggest = ContextKeyExpr.and(ContextKeyExpr.equals(`config.${NextActionPredictionEnabledSettingId}`, true), ContextKeyExpr.equals(`config.${NextActionPredictionSuggestOnRequestSettingId}`, true));
// The providers `isCopilotAgentHostProvider` accepts: Next Action Prediction serves Copilot chats only.
const inCopilotAgentHostSession = ContextKeyExpr.or(ChatContextKeys.chatAgentHostProviderId.isEqualTo('copilotcli'), ChatContextKeys.chatAgentHostProviderId.isEqualTo('copilot'));
// A new chat has no session to ask until its first send.
const hasSession = ChatContextKeys.chatSessionIsEmpty.negate();

registerAction2(class SuggestNextMessageAction extends Action2 {
	constructor() {
		super({
			id: NextActionPredictionSuggestCommandId,
			title: localize2('nextActionPrediction.suggest', "Suggest Next Message"),
			category,
			icon: Codicon.sparkle,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, canSuggest, hasSession),
			f1: true,
			// A reply, a steer while the agent works, or how to go on with what the user is typing: the runtime picks.
			keybinding: { primary: KeyMod.CtrlCmd | KeyCode.Quote, when: ContextKeyExpr.and(ChatContextKeys.inChatSession, inCopilotAgentHostSession), weight: KeybindingWeight.WorkbenchContrib },
			menu: { id: MenuId.ChatExecute, group: 'navigation', order: -12, when: ContextKeyExpr.and(inCopilotAgentHostSession, canSuggest, hasSession) },
		});
	}

	async run(accessor: ServicesAccessor, context?: IChatExecuteActionContext): Promise<void> {
		const widget = context?.widget ?? accessor.get(IChatWidgetService).lastFocusedWidget;
		const session = widget?.viewModel?.sessionResource;
		if (!widget || !session) {
			return;
		}
		const sessions = accessor.get(IChatSessionsService);
		const hovers = accessor.get(IHoverService);
		// Clicked in the input's toolbar: the user goes on in the input.
		if (getActiveElement()?.closest('.monaco-toolbar')) {
			widget.focusInput();
		}
		// Only for the input the user is in, or a question the chat shows: the runtime reads no other words, nor a slash command or a
		// shell line, and shows its suggestion nowhere else.
		if (!widget.visible || !((widget.inputEditor.hasTextFocus() && !/^\s*[/!]/.test(widget.getInput())) || accessor.get(IChatInputSuggestionService).hasAnswerSurface(session))) {
			return;
		}
		const suggested = await accessor.get(IProgressService).withProgress({ location: ProgressLocation.Window, title: localize('nextActionPrediction.suggesting', "Asking for a suggestion...") }, () => sessions.requestInputSuggestion(session));
		if (!suggested) {
			const message = localize('nextActionPrediction.noSuggestion', "No suggestion right now");
			status(message);
			// Beside the input the user is in, in both windows: the Agents window has no status bar.
			const target = widget.inputEditor.getDomNode();
			const hover = target ? hovers.showInstantHover({ content: message, target, position: { hoverPosition: HoverPosition.ABOVE } }) : undefined;
			if (hover) {
				disposableTimeout(() => hover.dispose(), 3000);
			}
		}
	}
});

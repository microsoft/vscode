/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AriaRole } from '../../../../../base/browser/ui/aria/aria.js';
import { IListAccessibilityProvider } from '../../../../../base/browser/ui/list/listWidget.js';
import { marked } from '../../../../../base/common/marked/marked.js';
import { isDefined } from '../../../../../base/common/types.js';
import { localize } from '../../../../../nls.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { isNextActionPredictionSteerMessage } from '../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { getTerminalExecutionTargetDescription, migrateLegacyTerminalToolSpecificData } from '../../common/chat.js';
import { getExplicitFileOrImageAttachmentSummary } from '../../common/attachments/chatVariableEntries.js';
import { ChatRequestQueueKind, IChatToolInvocation } from '../../common/chatService/chatService.js';
import { IChatResponseViewModel, isPendingDividerVM, isRequestVM, isResponseVM, isScheduledRequestVM } from '../../common/model/chatViewModel.js';
import { isToolResultInputOutputDetails, isToolResultOutputDetails, toolContentToA11yString } from '../../common/tools/languageModelToolsService.js';
import { CancelChatActionId } from '../actions/chatExecuteActions.js';
import { AcceptToolConfirmationActionId } from '../actions/chatToolActions.js';
import { ChatTreeItem, IChatResponseIdentity } from '../chat.js';
import { getChatRequestText, getChatScheduledRequestAccessibleText } from '../chatRequestText.js';

export const getToolConfirmationAlert = (accessor: ServicesAccessor, toolInvocation: IChatToolInvocation[]) => {
	const keybindingService = accessor.get(IKeybindingService);
	const contextKeyService = accessor.get(IContextKeyService);

	const acceptKb = keybindingService.lookupKeybinding(AcceptToolConfirmationActionId, contextKeyService)?.getAriaLabel();
	const cancelKb = keybindingService.lookupKeybinding(CancelChatActionId, contextKeyService)?.getAriaLabel();
	const authenticationServers = toolInvocation
		.map(invocation => invocation.state.get())
		.filter(state => state.type === IChatToolInvocation.StateKind.WaitingForAuthentication)
		.map(state => state.server.name);
	const text = toolInvocation.map(v => {
		const state = v.state.get();
		if (state.type === IChatToolInvocation.StateKind.WaitingForAuthentication) {
			return;
		}
		if (state.type === IChatToolInvocation.StateKind.WaitingForPostApproval) {
			const detail = isToolResultInputOutputDetails(state.resultDetails)
				? state.resultDetails.input
				: isToolResultOutputDetails(state.resultDetails)
					? undefined
					: toolContentToA11yString(state.contentForModel);
			return {
				title: localize('toolPostApprovalTitle', "Approve results of tool"),
				detail: detail,
			};
		}

		if (!(state.type === IChatToolInvocation.StateKind.WaitingForConfirmation && state.confirmationMessages?.message)) {
			return;
		}

		let input = '';
		if (v.toolSpecificData) {
			if (v.toolSpecificData.kind === 'terminal') {
				const terminalData = migrateLegacyTerminalToolSpecificData(v.toolSpecificData);
				input = terminalData.commandLine.toolEdited ?? terminalData.commandLine.original;
				const executionTarget = getTerminalExecutionTargetDescription(terminalData);
				if (executionTarget) {
					input = localize('terminalInputWithExecutionTarget', "{0} ({1})", input, executionTarget);
				}
			} else if (v.toolSpecificData.kind === 'extensions') {
				input = JSON.stringify(v.toolSpecificData.extensions);
			} else if (v.toolSpecificData.kind === 'input') {
				input = JSON.stringify(v.toolSpecificData.rawInput);
			} else if (v.toolSpecificData.kind === 'modifiedFilesConfirmation') {
				input = localize('modifiedFilesConfirmationInput', '{0} files', v.toolSpecificData.modifiedFiles.length);
			}
		}
		const titleObj = state.confirmationMessages?.title;
		const title = typeof titleObj === 'string' ? titleObj : titleObj?.value || '';
		return {
			title: (title + (input ? ': ' + input : '')).trim(),
			detail: undefined,
		};
	}).filter(isDefined);

	const messages: string[] = [];
	if (text.length > 0) {
		messages.push(acceptKb && cancelKb
			? localize('toolInvocationsHintKb', "Chat confirmation required: {0}. Press {1} to accept or {2} to cancel.", text.map(t => t.title).join(', '), acceptKb, cancelKb)
			: localize('toolInvocationsHint', "Chat confirmation required: {0}", text.map(t => t.title).join(', ')));
	}

	if (text.some(t => t.detail)) {
		messages.push(localize('toolInvocationsHintDetails', "Details: {0}", text.map(t => t.detail ? t.detail : '').join(' ')));
	}
	if (authenticationServers.length > 0) {
		messages.push(localize('toolAuthenticationHint', "MCP authentication required for {0}. Use the tool call buttons to authenticate, cancel, or disable the server for this session.", authenticationServers.join(', ')));
	}

	return messages.join(' ');
};

export class ChatAccessibilityProvider implements IListAccessibilityProvider<ChatTreeItem> {

	constructor(
		private readonly _getResponseIdentity: () => IChatResponseIdentity | undefined = () => undefined,
		@IAccessibleViewService private readonly _accessibleViewService: IAccessibleViewService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
	}
	getWidgetRole(): AriaRole {
		return 'list';
	}

	getRole(element: ChatTreeItem): AriaRole | undefined {
		return 'listitem';
	}

	getWidgetAriaLabel(): string {
		return localize('chat', "Chat");
	}

	getAriaLabel(element: ChatTreeItem): string {
		if (isScheduledRequestVM(element)) {
			return getChatScheduledRequestAccessibleText(element);
		}
		if (isPendingDividerVM(element)) {
			if (element.dividerKind === ChatRequestQueueKind.Draft && element.draft) {
				return [element.draft.label, element.draft.detail, element.draft.warning].filter(isDefined).join(', ');
			}
			if (element.dividerKind === 'scheduled') {
				return localize('scheduledDividerAria', "Scheduled");
			}
			if (element.dividerKind === ChatRequestQueueKind.Steering) {
				return element.isSystemInitiated ? localize('systemDividerAria', "System notification") : localize('steeringDividerAria', "Steering");
			}
			return localize('queuedDividerAria', "Queued");
		}
		if (isRequestVM(element)) {
			const text = getChatRequestText(element).trim()
				|| getExplicitFileOrImageAttachmentSummary(element.variables)
				|| '';
			if (element.pendingKind === ChatRequestQueueKind.Draft) {
				return localize('suggestedDraftRequestAria', "Suggested draft, not sent: {0}", text);
			}
			if (isNextActionPredictionSteerMessage(element.agentHostMetadata)) {
				return localize('assistantSteerRequestAria', "Steered by your assistant: {0}", text);
			}
			return text;
		}

		if (isResponseVM(element)) {
			// Name who answers a chat answered by another agent than its session type serves.
			const identity = this._getResponseIdentity();
			const label = this._getLabelWithInfo(element);
			return identity ? localize('chatResponseFromIdentity', "{0}: {1}", identity.label, label) : label;
		}

		return '';
	}

	private _getLabelWithInfo(element: IChatResponseViewModel): string {
		const accessibleViewHint = this._accessibleViewService.getOpenAriaHint(AccessibilityVerbositySettingId.Chat);
		let label: string = '';

		const toolInvocation = element.response.value.filter(v => v.kind === 'toolInvocation');
		let toolInvocationHint = '';
		if (toolInvocation.length) {
			const waitingForConfirmation = toolInvocation.filter(v => {
				const state = v.state.get().type;
				return state === IChatToolInvocation.StateKind.WaitingForConfirmation
					|| state === IChatToolInvocation.StateKind.WaitingForPostApproval
					|| state === IChatToolInvocation.StateKind.WaitingForAuthentication;
			});
			if (waitingForConfirmation.length) {
				toolInvocationHint = this._instantiationService.invokeFunction(getToolConfirmationAlert, toolInvocation);
			}
		}
		const responseText = element.response.toString();
		let tableCount = 0;
		let codeBlockCount = 0;
		for (const token of marked.lexer(responseText)) {
			if (token.type === 'table') {
				tableCount++;
			} else if (token.type === 'code') {
				codeBlockCount++;
			}
		}
		let tableCountHint = '';
		switch (tableCount) {
			case 0:
				break;
			case 1:
				tableCountHint = localize('singleTableHint', "1 table ");
				break;
			default:
				tableCountHint = localize('multiTableHint', "{0} tables ", tableCount);
				break;
		}

		const fileTreeCount = element.response.value.filter(v => v.kind === 'treeData').length ?? 0;
		let fileTreeCountHint = '';
		switch (fileTreeCount) {
			case 0:
				break;
			case 1:
				fileTreeCountHint = localize('singleFileTreeHint', "1 file tree ");
				break;
			default:
				fileTreeCountHint = localize('multiFileTreeHint', "{0} file trees ", fileTreeCount);
				break;
		}

		const elicitationCount = element.response.value.filter(v => v.kind === 'elicitation2' || v.kind === 'elicitationSerialized');
		let elicitationHint = '';
		for (const elicitation of elicitationCount) {
			const title = typeof elicitation.title === 'string' ? elicitation.title : elicitation.title.value;
			const message = typeof elicitation.message === 'string' ? elicitation.message : elicitation.message.value;
			elicitationHint += title + ' ' + message;
		}

		switch (codeBlockCount) {
			case 0:
				label = accessibleViewHint
					? localize('noCodeBlocksHint', "{0}{1}{2}{3}{4} {5}", toolInvocationHint, fileTreeCountHint, elicitationHint, tableCountHint, responseText, accessibleViewHint)
					: localize('noCodeBlocks', "{0}{1}{2} {3}", fileTreeCountHint, elicitationHint, tableCountHint, responseText);
				break;
			case 1:
				label = accessibleViewHint
					? localize('singleCodeBlockHint', "{0}{1}{2}1 code block: {3} {4}{5}", toolInvocationHint, fileTreeCountHint, elicitationHint, tableCountHint, responseText, accessibleViewHint)
					: localize('singleCodeBlock', "{0}{1}1 code block: {2} {3}", fileTreeCountHint, elicitationHint, tableCountHint, responseText);
				break;
			default:
				label = accessibleViewHint
					? localize('multiCodeBlockHint', "{0}{1}{2}{3} code blocks: {4}{5} {6}", toolInvocationHint, fileTreeCountHint, elicitationHint, tableCountHint, codeBlockCount, responseText, accessibleViewHint)
					: localize('multiCodeBlock', "{0}{1}{2} code blocks: {3} {4}", fileTreeCountHint, elicitationHint, codeBlockCount, tableCountHint, responseText);
				break;
		}
		return label;
	}
}

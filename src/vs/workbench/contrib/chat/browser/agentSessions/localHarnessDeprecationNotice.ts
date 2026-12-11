/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createCommandUri, IMarkdownString, MarkdownString } from '../../../../../base/common/htmlContent.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ChatInputNotificationActionKind, IChatInputNotificationCommandAction } from '../widget/input/chatInputNotificationService.js';
import type { AgentSessionTarget } from './agentSessions.js';
import { copilotHarnessPolicyUrl } from './sessionTypeAvailability.js';

export const localHarnessSwitchToCopilotCommandId = 'workbench.action.chat.localHarnessDeprecationNotice.switchToCopilot';
export const localHarnessMoveToCopilotCommandId = 'workbench.action.chat.localHarnessDeprecationNotice.moveToCopilot';
/** Opens a link of a notice, named by its {@link LocalHarnessDeprecationNotice} and {@link LocalHarnessDeprecationNoticeLink}. */
export const localHarnessOpenLinkCommandId = 'workbench.action.chat.localHarnessDeprecationNotice.openLink';

export const ILocalHarnessDeprecationNoticeService = createDecorator<ILocalHarnessDeprecationNoticeService>('localHarnessDeprecationNoticeService');

/**
 * Tells users of the Local harness that it is deprecated, and offers them the way to the Copilot harness. A notice
 * that the user dismisses stays away, in every window.
 */
export interface ILocalHarnessDeprecationNoticeService {
	readonly _serviceBrand: undefined;

	/**
	 * Shows the notice in the input that switched from the Copilot harness `copilotTarget` to the Local harness, once
	 * that input no longer asks the survey about the switch.
	 */
	showSwitchNotice(inputUri: URI, copilotTarget: AgentSessionTarget): void;
}

/** The notices, each by the identifier that telemetry reports for it. */
export const enum LocalHarnessDeprecationNotice {
	/** A new Local harness chat that the user switched to from the Copilot harness. */
	Switch = 'localHarnessSwitchNotice',
	/** A Local harness chat that already has requests. */
	Migration = 'localHarnessMigrationNotice',
	/** A Local harness chat where the organization keeps the Local harness as the default. */
	Organization = 'localHarnessOrganizationNotice',
}

/** The links that every notice ends with, in this order, each by the identifier that telemetry reports for it. */
export const enum LocalHarnessDeprecationNoticeLink {
	LearnMore = 'learnMore',
	ReportIssue = 'reportIssue',
}

/** The words and action of a notice, before its action is bound to an input. */
export interface ILocalHarnessDeprecationNoticeContent {
	readonly title: string;
	readonly description: IMarkdownString;
	readonly action: IChatInputNotificationCommandAction;
}

const copilotHarnessUrl = 'https://aka.ms/vscode-copilot-harness';
const issuesUrl = 'https://github.com/microsoft/vscode/issues';

/** The page that a link of a notice opens, or `undefined` for anything else. */
export function getLocalHarnessDeprecationNoticeLinkUrl(notice: unknown, link: unknown): string | undefined {
	const learnMoreUrl = getLearnMoreUrl(notice);
	if (!learnMoreUrl) {
		return undefined;
	}
	switch (link) {
		case LocalHarnessDeprecationNoticeLink.LearnMore:
			return learnMoreUrl;
		case LocalHarnessDeprecationNoticeLink.ReportIssue:
			return issuesUrl;
		default:
			return undefined;
	}
}

function getLearnMoreUrl(notice: unknown): string | undefined {
	switch (notice) {
		case LocalHarnessDeprecationNotice.Switch:
		case LocalHarnessDeprecationNotice.Migration:
			return copilotHarnessUrl;
		// Members of an organization read what its policy means for them.
		case LocalHarnessDeprecationNotice.Organization:
			return copilotHarnessPolicyUrl;
		default:
			return undefined;
	}
}

function getTitle(): string {
	return localize('localHarnessDeprecationNotice.title', "The Local harness is deprecated");
}

/** The targets of the two links of a notice, which open through a command so that each link is reported on its own. */
function getLinks(notice: LocalHarnessDeprecationNotice): { readonly learnMore: string; readonly reportIssue: string } {
	return {
		learnMore: createCommandUri(localHarnessOpenLinkCommandId, notice, LocalHarnessDeprecationNoticeLink.LearnMore).toString(),
		reportIssue: createCommandUri(localHarnessOpenLinkCommandId, notice, LocalHarnessDeprecationNoticeLink.ReportIssue).toString(),
	};
}

function toDescription(value: string): IMarkdownString {
	return new MarkdownString(value, { isTrusted: { enabledCommands: [localHarnessOpenLinkCommandId] } });
}

/**
 * The action of a chat that has requests, named and described by what it does. Where the Copilot harness takes a
 * conversation as history, it moves the chat. Elsewhere it starts a chat with the conversation attached, and this one stays.
 */
function getMoveToCopilotAction(canImportConversation: boolean): IChatInputNotificationCommandAction {
	return {
		kind: ChatInputNotificationActionKind.Command,
		label: canImportConversation
			? localize('localHarnessMigrationNotice.move', "Move to Copilot")
			: localize('localHarnessMigrationNotice.continue', "Continue in Copilot"),
		tooltip: canImportConversation
			? localize('localHarnessMigrationNotice.moveTooltip', "Keep your conversation and draft in the Copilot harness, then archive this chat. Nothing will be sent automatically.")
			: localize('localHarnessMigrationNotice.continueTooltip', "Start a new Copilot harness chat with this conversation attached as context and your draft. This chat stays available. Nothing will be sent automatically."),
		telemetryActionId: canImportConversation ? 'moveToCopilot' : 'continueInCopilot',
		commandId: localHarnessMoveToCopilotCommandId,
		primary: true,
		// Only the X dismisses a notice, which is for good. Its action leaves the chat that shows it.
		keepOpen: true,
	};
}

/** The notice of a new Local harness chat that the user switched to from the Copilot harness. */
export function getLocalHarnessSwitchNoticeContent(): ILocalHarnessDeprecationNoticeContent {
	const links = getLinks(LocalHarnessDeprecationNotice.Switch);
	return {
		title: getTitle(),
		description: toDescription(localize('localHarnessSwitchNotice.description', "The Local harness will be removed in a future release. With the Copilot harness, your agents still run on your machine by default. Switch back anytime, and tell us if anything is missing. [Learn more]({0}) · [Report an issue]({1})", links.learnMore, links.reportIssue)),
		action: {
			kind: ChatInputNotificationActionKind.Command,
			label: localize('localHarnessSwitchNotice.switchBack', "Switch Back to Copilot"),
			telemetryActionId: 'switchToCopilot',
			commandId: localHarnessSwitchToCopilotCommandId,
			primary: true,
			keepOpen: true,
		},
	};
}

/**
 * The notice of a Local harness chat that already has requests. `canImportConversation` tells whether the Copilot
 * harness takes the conversation as history, which makes its action a move.
 */
export function getLocalHarnessMigrationNoticeContent(canImportConversation: boolean): ILocalHarnessDeprecationNoticeContent {
	const links = getLinks(LocalHarnessDeprecationNotice.Migration);
	return {
		title: getTitle(),
		description: toDescription(canImportConversation
			? localize('localHarnessMigrationNotice.description', "The Local harness will be removed in a future release. Move this chat to the Copilot harness, where your agents still run on your machine by default. [Learn more]({0}) · [Report an issue]({1})", links.learnMore, links.reportIssue)
			: localize('localHarnessMigrationNotice.continueDescription', "The Local harness will be removed in a future release. Continue this chat in the Copilot harness, where your agents still run on your machine by default. [Learn more]({0}) · [Report an issue]({1})", links.learnMore, links.reportIssue)),
		action: getMoveToCopilotAction(canImportConversation),
	};
}

/**
 * The notice of a Local harness chat where the organization keeps the Local harness as the default. Its words are the
 * same in every chat; its action moves a chat that has requests, as that of
 * {@link getLocalHarnessMigrationNoticeContent} does, and switches the harness of one that has none.
 */
export function getLocalHarnessOrganizationNoticeContent(chatHasRequests: boolean, canImportConversation: boolean): ILocalHarnessDeprecationNoticeContent {
	const links = getLinks(LocalHarnessDeprecationNotice.Organization);
	return {
		title: getTitle(),
		description: toDescription(localize('localHarnessOrganizationNotice.description', "Your organization keeps the Local harness as the default for now. It will be removed in a future release and replaced by the Copilot harness, where your agents still run on your machine by default. [Learn more]({0}) · [Report an issue]({1})", links.learnMore, links.reportIssue)),
		action: chatHasRequests ? getMoveToCopilotAction(canImportConversation) : {
			kind: ChatInputNotificationActionKind.Command,
			label: localize('localHarnessOrganizationNotice.switch', "Switch to Copilot"),
			telemetryActionId: 'switchToCopilot',
			commandId: localHarnessSwitchToCopilotCommandId,
			primary: true,
			keepOpen: true,
		},
	};
}

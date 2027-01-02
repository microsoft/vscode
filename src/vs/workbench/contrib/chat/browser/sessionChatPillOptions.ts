/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { toAction, type IAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { localize } from '../../../../nls.js';
import { ChatPillSingleEntry, type IChatDropdownPillOptions } from '../../../browser/chatDropdownPill.js';
import { computePullRequestIcon } from '../../../common/chatPullRequest.js';
import { type ISessionChatPillFilter, SessionChatPillKind } from '../common/sessionChatPills.js';

/** The checked choices for a pill's show-all or filtered view. */
export function getSessionChatPillFilterActions(
	kind: SessionChatPillKind,
	filter: ISessionChatPillFilter,
	filteredOption: { readonly id: string; readonly label: string },
): readonly IAction[] {
	const showAll = filter.showAll.get();
	return [
		toAction({
			id: `chatInputPills.${kind}.showAll`,
			label: localize('chatInputPills.showAll', "Show All"),
			checked: showAll,
			run: () => filter.setShowAll(true),
		}),
		toAction({
			id: `chatInputPills.${kind}.${filteredOption.id}`,
			label: filteredOption.label,
			checked: !showAll,
			run: () => filter.setShowAll(false),
		}),
	];
}

/** Shared presentation of the pull requests pill. */
export const sessionPullRequestsPillOptions: IChatDropdownPillOptions = {
	widgetId: 'sessionPullRequests',
	icon: computePullRequestIcon('open'),
	title: localize('sessionPullRequests.title', "Pull Requests"),
	summaryLabel: count => count === 1
		? localize('sessionPullRequests.countSingle', "1 Pull Request")
		: localize('sessionPullRequests.count', "{0} Pull Requests", count),
	summaryAriaLabel: count => count === 1
		? localize('sessionPullRequests.showSingle', "Show 1 pull request")
		: localize('sessionPullRequests.show', "Show {0} pull requests", count),
};

/** Shared presentation of the issues pill. */
export const sessionIssuesPillOptions: IChatDropdownPillOptions = {
	widgetId: 'sessionIssues',
	icon: Codicon.issues,
	title: localize('sessionIssues.title', "Issues"),
	summaryLabel: count => count === 1
		? localize('sessionIssues.countSingle', "1 Issue")
		: localize('sessionIssues.count', "{0} Issues", count),
	summaryAriaLabel: count => count === 1
		? localize('sessionIssues.showSingle', "Show 1 issue")
		: localize('sessionIssues.show', "Show {0} issues", count),
};

/** Shared presentation of the references pill. */
export const sessionReferencesPillOptions: IChatDropdownPillOptions = {
	widgetId: 'sessionReferences',
	icon: Codicon.bookmark,
	title: localize('sessionReferences.title', "References"),
	summaryLabel: count => count === 1
		? localize('sessionReferences.countSingle', "1 Reference")
		: localize('sessionReferences.count', "{0} References", count),
	summaryAriaLabel: count => count === 1
		? localize('sessionReferences.showSingle', "Show 1 reference")
		: localize('sessionReferences.show', "Show {0} references", count),
	singleEntry: ChatPillSingleEntry.Summary,
};

/** Shared presentation of the active browsers pill. */
export const sessionBrowsersPillOptions: IChatDropdownPillOptions = {
	widgetId: 'sessionBrowsers',
	icon: Codicon.globe,
	title: localize('sessionBrowsers.title', "Browsers"),
	summaryLabel: count => count === 1
		? localize('sessionBrowsers.countSingle', "1 Active Browser")
		: localize('sessionBrowsers.count', "{0} Active Browsers", count),
	summaryAriaLabel: count => count === 1
		? localize('sessionBrowsers.showSingle', "Show 1 browser")
		: localize('sessionBrowsers.show', "Show {0} browsers", count),
};

/** Shared presentation of the customizations pill. */
export const sessionCustomizationsPillOptions: IChatDropdownPillOptions = {
	widgetId: 'sessionCustomizations',
	icon: Codicon.extensions,
	title: localize('sessionCustomizations.title', "Customizations"),
	summaryLabel: count => count === 1
		? localize('sessionCustomizations.countSingle', "1 Customization")
		: localize('sessionCustomizations.count', "{0} Customizations", count),
	summaryAriaLabel: count => count === 1
		? localize('sessionCustomizations.showSingle', "Show 1 customization")
		: localize('sessionCustomizations.show', "Show {0} customizations", count),
	singleEntry: ChatPillSingleEntry.Summary,
};

/** Shared presentation of the canvases pill. */
export const sessionCanvasesPillOptions: IChatDropdownPillOptions = {
	widgetId: 'sessionCanvases',
	icon: Codicon.preview,
	title: localize('sessionCanvases.title', "Canvases"),
	summaryLabel: count => count === 1
		? localize('sessionCanvases.countSingle', "1 Canvas")
		: localize('sessionCanvases.count', "{0} Canvases", count),
	summaryAriaLabel: count => count === 1
		? localize('sessionCanvases.showSingle', "Show 1 canvas")
		: localize('sessionCanvases.show', "Show {0} canvases", count),
	promotedActionIcon: Codicon.closeCompact,
};

/** Shared presentation of the subagents pill. */
export const sessionSubagentsPillOptions: IChatDropdownPillOptions = {
	widgetId: 'sessionSubagents',
	icon: Codicon.agent,
	title: localize('sessionSubagents.title', "Subagents"),
	summaryLabel: count => count === 1
		? localize('sessionSubagents.countSingle', "1 Subagent")
		: localize('sessionSubagents.count', "{0} Subagents", count),
	summaryAriaLabel: count => count === 1
		? localize('sessionSubagents.showSingle', "Show 1 subagent")
		: localize('sessionSubagents.show', "Show {0} subagents", count),
	singleEntry: ChatPillSingleEntry.Summary,
};

/** Background shells always open a list, including when only one is active. */
export const sessionBackgroundShellsPillOptions: IChatDropdownPillOptions = {
	widgetId: 'sessionBackgroundShells',
	icon: Codicon.terminal,
	title: localize('sessionBackgroundShells.title', "Background Shells"),
	summaryLabel: count => count === 1
		? localize('sessionBackgroundShells.countSingle', "1 Background Shell")
		: localize('sessionBackgroundShells.count', "{0} Background Shells", count),
	summaryAriaLabel: count => count === 1
		? localize('sessionBackgroundShells.showSingle', "Show 1 background shell")
		: localize('sessionBackgroundShells.show', "Show {0} background shells", count),
	singleEntry: ChatPillSingleEntry.Summary,
	openHoverOnSelect: true,
};

/**
 * The host pill: names the remote host the session's agent executes on. A
 * single host is rendered inline (icon + host label) so the fact reads without
 * opening anything.
 */
export const sessionHostPillOptions: IChatDropdownPillOptions = {
	widgetId: 'sessionHost',
	icon: Codicon.remote,
	title: localize('sessionHost.title', "Host"),
	summaryLabel: count => count === 1
		? localize('sessionHost.countSingle', "1 Host")
		: localize('sessionHost.count', "{0} Hosts", count),
	summaryAriaLabel: count => count === 1
		? localize('sessionHost.showSingle', "Show 1 host")
		: localize('sessionHost.show', "Show {0} hosts", count),
};

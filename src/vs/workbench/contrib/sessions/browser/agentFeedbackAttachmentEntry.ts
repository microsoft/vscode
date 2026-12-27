/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { basename, isEqualOrParent, relativePath } from '../../../../base/common/resources.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { authorForFeedbackKind } from '../../../../platform/agentHost/common/meta/agentFeedbackAnnotations.js';
import { formatAgentFeedbackPrompt, IAgentFeedbackVariableEntry } from '../../chat/common/attachments/chatVariableEntries.js';
import { IAgentFeedback } from './agentFeedbackModel.js';

/**
 * Stable prefix used for the id of the agent feedback chat attachment. One
 * attachment exists per session resource, so the id is the prefix plus the
 * session resource string.
 */
export const ATTACHMENT_ID_PREFIX = 'agentFeedback:';

/**
 * Builds the chat attachment variable entry that carries the given feedback
 * items into a chat request. The shape is shared between the reactive
 * attachment contribution (non-agent-host sessions) and the agent-host submit
 * flow so both produce identical attachments.
 *
 * For agent-host sessions, pass {@link annotationsResource} (the session's
 * annotations channel URI) so the request emits
 * {@link MessageAnnotationsAttachment}s referencing the specific comments.
 */
export function createAgentFeedbackVariableEntry(sessionResource: URI, feedbackItems: readonly IAgentFeedback[], annotationsResource?: URI): IAgentFeedbackVariableEntry {
	return {
		kind: 'agentFeedback',
		id: ATTACHMENT_ID_PREFIX + sessionResource.toString(),
		name: feedbackItems.length === 1
			? localize('agentFeedback.one', "1 comment")
			: localize('agentFeedback.many', "{0} comments", feedbackItems.length),
		icon: Codicon.comment,
		sessionResource,
		annotationsResource,
		feedbackItems: feedbackItems.map(toFeedbackItem),
		value: buildAgentFeedbackValue(feedbackItems),
	};
}

function toFeedbackItem(item: IAgentFeedback): IAgentFeedbackVariableEntry['feedbackItems'][number] {
	return {
		id: item.id,
		text: item.text,
		resourceUri: item.resourceUri,
		range: item.range,
		codeSelection: item.codeSelection,
		diffHunks: item.diffHunks,
		sourcePRReviewCommentId: item.sourcePRReviewCommentId,
		sourcePullRequest: item.sourcePullRequest,
		replies: item.replies?.map(reply => reply.text),
	};
}

/**
 * Builds a rich string value for the agent feedback attachment from the
 * selection and diff context already stored on each feedback item. This value
 * is what the agent ultimately reads as the textual representation of the
 * feedback.
 */
export function buildAgentFeedbackValue(feedbackItems: readonly IAgentFeedback[]): string {
	const parts: string[] = ['The following comments were made on the code changes:'];
	for (const item of feedbackItems) {
		const fileName = basename(item.resourceUri);
		const lineRef = item.range.startLineNumber === item.range.endLineNumber
			? `${item.range.startLineNumber}`
			: `${item.range.startLineNumber}-${item.range.endLineNumber}`;

		let part = `[${fileName}:${lineRef}]`;
		if (item.sourcePRReviewCommentId) {
			const pullRequest = item.sourcePullRequest
				? ` on ${item.sourcePullRequest.owner}/${item.sourcePullRequest.repo}#${item.sourcePullRequest.number}`
				: '';
			part += `\n(PR review comment${pullRequest}, thread ID: ${item.sourcePRReviewCommentId} — resolve this thread when addressed)`;
		}
		if (item.codeSelection) {
			part += `\nSelection:\n\`\`\`\n${item.codeSelection}\n\`\`\``;
		}
		if (item.diffHunks) {
			part += `\nDiff Hunks:\n\`\`\`diff\n${item.diffHunks}\n\`\`\``;
		}
		part += `\nComment (${authorForFeedbackKind(item.kind)}): ${item.text}`;
		if (item.replies?.length) {
			for (const reply of item.replies) {
				part += `\nReply (${reply.author}): ${reply.text}`;
			}
		}
		parts.push(part);
	}

	return parts.join('\n\n');
}

/** Appends draft feedback comments to a new-session prompt. */
export function buildNewSessionPrompt(prompt: string, feedbackItems: readonly IAgentFeedback[], workspaceRoots: readonly URI[]): string {
	return formatAgentFeedbackPrompt(prompt.trim(), feedbackItems.map(toFeedbackItem), resource => {
		const containingRoot = workspaceRoots.find(root => isEqualOrParent(resource, root));
		const workspaceRelativePath = containingRoot && relativePath(containingRoot, resource);
		return workspaceRelativePath || (resource.scheme === Schemas.file ? resource.fsPath.replaceAll('\\', '/') : resource.path);
	});
}

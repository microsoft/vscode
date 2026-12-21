/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChatProgressVerbosity, ThinkingDisplayMode } from '../../../common/constants.js';
import { IChatRendererContent } from '../../../common/model/chatViewModel.js';

/**
 * Computes a stable per-response persistence key for a collapsible progress row
 * so manual expansion and completed-disclosure membership survive streaming deltas,
 * synthetic tool-chain containers, and list virtualization.
 */
export function getProgressPartPersistenceKey(
	part: IChatRendererContent | undefined,
	contentIndex: number,
	isToolChain = false,
): string {
	const prefix = isToolChain ? 'chain:' : '';
	if (!part) {
		return `${prefix}unknown:${contentIndex}`;
	}
	switch (part.kind) {
		case 'toolInvocation':
		case 'toolInvocationSerialized':
			return `${prefix}tool:${part.toolCallId}`;
		case 'thinking':
			return `thinking:${part.id ?? contentIndex}`;
		case 'externalEdit':
			return `${prefix}externalEdit:${part.uri.toString()}:${part.undoStopId ?? contentIndex}`;
		case 'hook':
			return `${prefix}hook:${part.hookType}:${part.toolDisplayName ?? ''}:${contentIndex}`;
		case 'markdownContent':
			return `${prefix}markdown:${part.codeblockUri?.uri.toString() ?? contentIndex}`;
		default:
			return `${prefix}${part.kind}:${contentIndex}`;
	}
}

/**
 * Presentation decisions derived from `chat.persistentProgress` and
 * `chat.persistentProgressVerbosity`, keeping layout invariants in one place
 * instead of scattering verbosity checks across content parts and renderers.
 */
export interface IChatProgressPresentationPolicy {
	readonly verbosity: ChatProgressVerbosity | undefined;
	readonly thinkingDisplayMode: ThinkingDisplayMode;
	readonly expandReasoningByDefault: boolean;
	readonly expandToolChainByDefault: boolean;
	readonly autoExpandWhileStreaming: boolean;
	readonly autoCollapseMidTurn: boolean;
	readonly groupIntoConversationSection: boolean;
	readonly groupSingleTool: boolean;
	readonly fadeInAppendedItems: boolean;
	readonly preserveUserExpandedOnComplete: boolean;
	readonly promoteSingleItemOnComplete: boolean;
}

/**
 * Normalizes a raw `chat.persistentProgressVerbosity` configuration value,
 * treating unknown values as the {@link ChatProgressVerbosity.Compact} default.
 */
export function normalizePersistentProgressVerbosity(value: unknown): ChatProgressVerbosity {
	switch (value) {
		case ChatProgressVerbosity.Verbose:
		case ChatProgressVerbosity.Conversation:
		case ChatProgressVerbosity.Folded:
			return value;
		default:
			return ChatProgressVerbosity.Compact;
	}
}

/**
 * Computes the cohesive progress presentation policy for a response render.
 * Legacy renders (`persistentProgress === false`) preserve `fallbackThinkingMode`.
 */
export function getChatProgressPresentationPolicy(
	persistentProgress: boolean,
	verbosity: ChatProgressVerbosity | undefined,
	fallbackThinkingMode: ThinkingDisplayMode,
): IChatProgressPresentationPolicy {
	if (!persistentProgress) {
		return {
			verbosity: undefined,
			thinkingDisplayMode: fallbackThinkingMode,
			expandReasoningByDefault: false,
			expandToolChainByDefault: false,
			autoExpandWhileStreaming: fallbackThinkingMode === ThinkingDisplayMode.CollapsedPreview,
			autoCollapseMidTurn: true,
			groupIntoConversationSection: false,
			groupSingleTool: true,
			fadeInAppendedItems: false,
			preserveUserExpandedOnComplete: false,
			promoteSingleItemOnComplete: true,
		};
	}

	const normalized = normalizePersistentProgressVerbosity(verbosity);
	switch (normalized) {
		case ChatProgressVerbosity.Verbose:
			return {
				verbosity: normalized,
				thinkingDisplayMode: ThinkingDisplayMode.CollapsedPreview,
				expandReasoningByDefault: true,
				expandToolChainByDefault: true,
				autoExpandWhileStreaming: true,
				autoCollapseMidTurn: false,
				groupIntoConversationSection: false,
				groupSingleTool: true,
				fadeInAppendedItems: false,
				preserveUserExpandedOnComplete: false,
				promoteSingleItemOnComplete: true,
			};
		case ChatProgressVerbosity.Conversation:
			return {
				verbosity: normalized,
				thinkingDisplayMode: ThinkingDisplayMode.Collapsed,
				expandReasoningByDefault: false,
				expandToolChainByDefault: false,
				autoExpandWhileStreaming: false,
				autoCollapseMidTurn: true,
				groupIntoConversationSection: true,
				groupSingleTool: true,
				fadeInAppendedItems: false,
				preserveUserExpandedOnComplete: false,
				promoteSingleItemOnComplete: true,
			};
		case ChatProgressVerbosity.Folded:
			return {
				verbosity: normalized,
				thinkingDisplayMode: ThinkingDisplayMode.Collapsed,
				expandReasoningByDefault: false,
				expandToolChainByDefault: false,
				autoExpandWhileStreaming: false,
				autoCollapseMidTurn: false,
				groupIntoConversationSection: false,
				groupSingleTool: true,
				fadeInAppendedItems: true,
				preserveUserExpandedOnComplete: true,
				promoteSingleItemOnComplete: false,
			};
		case ChatProgressVerbosity.Compact:
			return {
				verbosity: normalized,
				thinkingDisplayMode: ThinkingDisplayMode.CollapsedPreview,
				expandReasoningByDefault: false,
				expandToolChainByDefault: false,
				autoExpandWhileStreaming: true,
				autoCollapseMidTurn: true,
				groupIntoConversationSection: false,
				groupSingleTool: false,
				fadeInAppendedItems: false,
				preserveUserExpandedOnComplete: false,
				promoteSingleItemOnComplete: true,
			};
	}
}

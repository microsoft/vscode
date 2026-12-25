/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { appendEscapedMarkdownInlineCode, MarkdownString, type IMarkdownString } from '../../../../base/common/htmlContent.js';
import { ResourceSet } from '../../../../base/common/map.js';
import { escapeControlAndFormatCharacters } from '../../../../base/common/strings.js';
import { localize } from '../../../../nls.js';
import { chatEditingSessionIsReady, ChatEditingSessionState, ModifiedFileEntryState } from './editing/chatEditingService.js';
import { IChatModel } from './model/chatModel.js';
import { isLegacyChatTerminalToolInvocationData, type IChatSessionStats, type IChatTerminalToolInvocationData, type ILegacyChatTerminalToolInvocationData } from './chatService/chatService.js';
import { ChatModeKind } from './constants.js';

export function checkModeOption(mode: ChatModeKind, option: boolean | ((mode: ChatModeKind) => boolean) | undefined): boolean | undefined {
	if (option === undefined) {
		return undefined;
	}
	if (typeof option === 'function') {
		return option(mode);
	}
	return option;
}

/**
 * @deprecated This is the old API shape, we should support this for a while before removing it so
 * we don't break existing chats
 */
export function migrateLegacyTerminalToolSpecificData(data: IChatTerminalToolInvocationData | ILegacyChatTerminalToolInvocationData): IChatTerminalToolInvocationData {
	if (isLegacyChatTerminalToolInvocationData(data)) {
		data = {
			kind: 'terminal',
			commandLine: {
				original: data.command,
				toolEdited: undefined,
				userEdited: undefined
			},
			language: data.language
		} satisfies IChatTerminalToolInvocationData;
	}
	return data;
}

/**
 * Describes where a terminal command runs, for display before it is approved.
 * Control and format characters are shown as escapes so a directory name
 * containing them cannot break the line or reorder how it reads.
 */
export function getTerminalExecutionTargetMessage(data: Pick<IChatTerminalToolInvocationData, 'executionTarget'>): IMarkdownString | undefined {
	const lines = describeTerminalExecutionTarget(data, appendEscapedMarkdownInlineCode);
	return lines.length ? new MarkdownString(lines.join('  \n')) : undefined;
}

/** Plain-text form of {@link getTerminalExecutionTargetMessage} for screen readers. */
export function getTerminalExecutionTargetDescription(data: Pick<IChatTerminalToolInvocationData, 'executionTarget'>): string | undefined {
	const lines = describeTerminalExecutionTarget(data, value => value);
	return lines.length ? lines.join(', ') : undefined;
}

function describeTerminalExecutionTarget(data: Pick<IChatTerminalToolInvocationData, 'executionTarget'>, formatValue: (value: string) => string): string[] {
	const target = data.executionTarget;
	const lines: string[] = [];
	if (target?.workingDirectory) {
		lines.push(localize('chat.terminal.workingDirectory', "Working directory: {0}", formatValue(escapeControlAndFormatCharacters(target.workingDirectory))));
	}
	if (target?.environment) {
		lines.push(localize('chat.terminal.environment', "Environment: {0}", formatValue(escapeControlAndFormatCharacters(target.environment))));
	}
	return lines;
}

export async function awaitStatsForSession(model: IChatModel): Promise<IChatSessionStats | undefined> {
	if (!model.editingSession) {
		return undefined;
	}

	await chatEditingSessionIsReady(model.editingSession);
	if (!model.editingSession) {
		return undefined;
	}

	const resolved = await Promise.all(model.editingSession.entries.get().map(async entry => {
		await entry.getDiffInfo?.();
		return entry.updateSessionDiffStats?.();
	}));
	if (!model.editingSession || resolved.includes(false)) {
		return undefined;
	}

	const stats = getStatsForSession(model);
	// An omitted summary keeps the sidebar's cached diff, even after the last edit was undone.
	if (!stats && model.editingSession.state.get() === ChatEditingSessionState.Idle) {
		return { fileCount: 0, added: 0, removed: 0 };
	}
	return stats;
}

export function getStatsForSession(model: IChatModel): IChatSessionStats | undefined {
	if (!model.editingSession) {
		return undefined;
	}

	const diffs = model.editingSession.entries.get();
	const reduceResult = diffs.reduce((acc, diff) => {
		const stats = diff.sessionDiffStats;
		// Rejecting the last pending hunk can leave earlier kept edits in the file.
		const unchanged = stats ? stats.added === 0 && stats.removed === 0 : diff.state.get() === ModifiedFileEntryState.Rejected;
		if (unchanged) {
			return acc;
		}
		acc.fileUris.add(diff.originalURI);
		acc.added += stats?.added ?? diff.linesAdded?.get() ?? 0;
		acc.removed += stats?.removed ?? diff.linesRemoved?.get() ?? 0;
		return acc;
	}, { fileUris: new ResourceSet(), added: 0, removed: 0 });

	if (reduceResult.fileUris.size > 0 && (reduceResult.added > 0 || reduceResult.removed > 0)) {
		return {
			fileCount: reduceResult.fileUris.size,
			added: reduceResult.added,
			removed: reduceResult.removed
		};
	}
	return undefined;
}

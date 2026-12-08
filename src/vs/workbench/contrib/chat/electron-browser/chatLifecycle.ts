/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ShutdownReason } from '../../../services/lifecycle/common/lifecycle.js';
import { raceTimeout } from '../../../../base/common/async.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { resumesSessionsAfterShutdown } from '../../../../platform/agentHost/common/agentHostSchema.js';
import { AgentHostResumeSessionsAfterRestartSettingId, type IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { AgentSessionProviders } from '../browser/agentSessions/agentSessions.js';
import { type IAgentSession, isSessionInProgressStatus } from '../browser/agentSessions/agentSessionsModel.js';
import type { IChatInFlightRequest } from '../common/chatService/chatService.js';
import { isLocalAgentHostTarget, isRemoteAgentHostTarget } from '../common/chatSessionsService.js';

type ShutdownWarningSession = Pick<IAgentSession, 'isArchived' | 'providerType' | 'status'>;

/** How long quitting waits for the local Agent Host to say whether it continues its working chats. */
const LOCAL_AGENT_HOST_RESUME_QUERY_TIMEOUT_MS = 2000;

export function getEffectiveSessionShutdownReason(reason: ShutdownReason, windowCount: number, macintosh: boolean): ShutdownReason {
	return reason === ShutdownReason.CLOSE && !macintosh && windowCount === 1 ? ShutdownReason.QUIT : reason;
}

export async function confirmSessionShutdown(dialogService: IDialogService, reason: ShutdownReason): Promise<boolean> {
	let message: string;
	let detail: string;
	switch (reason) {
		case ShutdownReason.CLOSE:
			message = localize('closeTheWindow.message', "A session is in progress. Are you sure you want to close the window?");
			detail = localize('closeTheWindow.detail', "The session will stop if you close the window.");
			break;
		case ShutdownReason.LOAD:
			message = localize('changeWorkspace.message', "A session is in progress. Are you sure you want to change the workspace?");
			detail = localize('changeWorkspace.detail', "The session will stop if you change the workspace.");
			break;
		case ShutdownReason.RELOAD:
			message = localize('reloadTheWindow.message', "A session is in progress. Are you sure you want to reload the window?");
			detail = localize('reloadTheWindow.detail', "The session will stop if you reload the window.");
			break;
		default:
			message = isMacintosh ? localize('quit.message', "A session is in progress. Are you sure you want to quit?") : localize('exit.message', "A session is in progress. Are you sure you want to exit?");
			detail = isMacintosh ? localize('quit.detail', "The session will stop if you quit.") : localize('exit.detail', "The session will stop if you exit.");
			break;
	}

	return (await dialogService.confirm({ message, detail, custom: true })).confirmed;
}

export function shouldWarnForInFlightSessionShutdown(sessionTypes: readonly string[], reason: ShutdownReason): boolean {
	return reason === ShutdownReason.QUIT && sessionTypes.some(isLocalAgentHostTarget);
}

/**
 * @param localAgentHostResumes Whether the local Agent Host continues its working chats once VS Code has started again.
 */
export function shouldWarnForSessionShutdown(session: ShutdownWarningSession, reason: ShutdownReason, localAgentHostResumes = false): boolean {
	if (!isSessionInProgressStatus(session.status) || session.providerType === AgentSessionProviders.Cloud || session.isArchived()) {
		return false;
	}

	if (isRemoteAgentHostTarget(session.providerType)) {
		return false;
	}

	if (isLocalAgentHostTarget(session.providerType)) {
		return reason === ShutdownReason.QUIT && !localAgentHostResumes;
	}

	return true;
}

/** The chat work of a window that shutting down would stop. */
export interface IChatShutdownWork {
	readonly inFlightRequests: readonly IChatInFlightRequest[];
	readonly sessions: readonly ShutdownWarningSession[];
}

/**
 * Whether shutting down stops chat work the user should confirm.
 *
 * @param localAgentHostResumes Whether the local Agent Host continues its working chats, including the requests in
 * `work`, once VS Code has started again. Asked only when the local Agent Host's work is all that would stop.
 */
export async function shouldWarnForChatShutdown(work: IChatShutdownWork, reason: ShutdownReason, localAgentHostResumes: () => Promise<boolean>): Promise<boolean> {
	if (!hasChatWorkThatStops(work, reason, false)) {
		return false;
	}
	return hasChatWorkThatStops(work, reason, true) || !await localAgentHostResumes();
}

/**
 * @param localAgentHostResumes Whether the local Agent Host continues its working chats once VS Code has started again.
 */
export function hasChatWorkThatStops(work: IChatShutdownWork, reason: ShutdownReason, localAgentHostResumes: boolean): boolean {
	if (!localAgentHostResumes && shouldWarnForInFlightSessionShutdown(work.inFlightRequests.map(request => request.sessionType), reason)) {
		return true;
	}
	return work.sessions.some(session => shouldWarnForSessionShutdown(session, reason, localAgentHostResumes));
}

/**
 * Whether the local Agent Host continues all of its working chats, including the turns of `inFlightRequests`, once VS
 * Code has started again, so shutting down does not stop them. Only the Agent Host knows which agent each chat runs on,
 * whether that agent can run it unattended, whether it waits for the user, and whether a request has reached it.
 *
 * @param willRestart Whether VS Code starts again right after quitting, e.g. to install an update or to relaunch.
 */
export async function willLocalAgentHostResumeWorkingChats(configurationService: IConfigurationService, agentHostService: Pick<IAgentHostService, 'willResumeWorkingChatsAfterShutdown'>, inFlightRequests: readonly IChatInFlightRequest[], willRestart: boolean): Promise<boolean> {
	if (!resumesSessionsAfterShutdown(configurationService.getValue(AgentHostResumeSessionsAfterRestartSettingId), willRestart) || !agentHostService.willResumeWorkingChatsAfterShutdown) {
		return false;
	}
	const turnIds: string[] = [];
	for (const request of inFlightRequests) {
		if (!isLocalAgentHostTarget(request.sessionType)) {
			continue;
		}
		// A request still creating its session is not on the Agent Host yet.
		if (request.requestId === undefined) {
			return false;
		}
		// The Agent Host runs a request as the turn with its id.
		turnIds.push(request.requestId);
	}
	try {
		return await raceTimeout(agentHostService.willResumeWorkingChatsAfterShutdown(turnIds, willRestart), LOCAL_AGENT_HOST_RESUME_QUERY_TIMEOUT_MS) === true;
	} catch {
		return false;
	}
}

/**
 * Returns why chat blocks an unattended restart. Unlike the shutdown warnings, archived sessions
 * and sessions on remote agent hosts also block, since nobody is around to resume them.
 */
export function getChatUnattendedRestartBlocker(requestInProgress: boolean, pendingRequestSessionTypes: readonly string[], sessions: readonly Pick<IAgentSession, 'providerType' | 'status'>[]): string | undefined {
	if (requestInProgress || pendingRequestSessionTypes.length > 0) {
		return 'chat.requestInProgress';
	}

	if (sessions.some(session => session.providerType !== AgentSessionProviders.Cloud && isSessionInProgressStatus(session.status))) {
		return 'chat.sessionInProgress';
	}

	return undefined;
}

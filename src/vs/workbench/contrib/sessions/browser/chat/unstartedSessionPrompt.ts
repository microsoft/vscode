/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAction, toAction } from '../../../../../base/common/actions.js';
import { createErrorWithActions, isErrorWithActions, toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { INotificationService, NotificationMessage, Severity } from '../../../../../platform/notification/common/notification.js';
import { IChatDraft } from '../../../chat/common/attachments/chatDraft.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';

/** How the composer of a new session that did not start takes its prompt back ({@link offerUnstartedSessionPrompt}). */
export interface IUnstartedSessionPromptRecovery {
	/** The prompt as the user wrote it, with its attachments and inline references. */
	readonly input: IChatDraft;
	/** Whether the composer is still there. */
	isAlive(): boolean;
	/**
	 * Gives the prompt back to the composer, only while its input is empty and idle and shows it: never over what the user
	 * wrote since, nor while it sends, `busy` then; `gone` once the composer is gone.
	 */
	restore(): 'restored' | 'busy' | 'gone';
}

/** The message of a new session that failed to start with `error`. */
function getUnstartedSessionErrorMessage(error: unknown): string {
	return localize('unstartedSessionPrompt.failed', "Couldn't start the session: {0}", toErrorMessage(error));
}

/** Reports that a new session failed to start with `error`, with the actions of `error`, such as one to show its details. */
export function getUnstartedSessionError(error: unknown): NotificationMessage {
	const message = getUnstartedSessionErrorMessage(error);
	return isErrorWithActions(error) ? createErrorWithActions(message, error.actions) : message;
}

/** The services that {@link offerUnstartedSessionPrompt} reports with, which outlive the composer that it reports for. */
export interface IUnstartedSessionPromptServices {
	readonly notificationService: INotificationService;
	readonly clipboardService: IClipboardService;
	readonly sessionsProvidersService: ISessionsProvidersService;
}

/**
 * Reports that `session` did not start, failing with `error` or, without one, not started, such as when it was cancelled,
 * and offers the prompt that its composer did not take back: to restore it, once the composer can take it, or to copy it,
 * also once the composer is gone. Takes its services rather than an accessor, as the composer's scope can be gone by then.
 */
export function offerUnstartedSessionPrompt({ notificationService, clipboardService, sessionsProvidersService }: IUnstartedSessionPromptServices, session: ISession | undefined, recovery: IUnstartedSessionPromptRecovery, error: unknown): void {
	// The actions of the failure, such as one to show its details, come first.
	const actions: IAction[] = isErrorWithActions(error) ? [...error.actions] : [];
	if (recovery.isAlive()) {
		actions.push(toAction({
			id: 'unstartedSessionPrompt.restore', label: localize('unstartedSessionPrompt.restore', "Restore Prompt"), run: async () => {
				// Never over what the user wrote since, nor while it sends, nor once it is gone: the prompt goes to the clipboard instead.
				if (recovery.restore() !== 'restored') {
					await clipboardService.writeText(recovery.input.inputText);
					notificationService.info(localize('unstartedSessionPrompt.copiedInstead', "The composer can't take the prompt back now, so it was copied to the clipboard instead."));
				}
			},
		}));
	}
	actions.push(toAction({ id: 'unstartedSessionPrompt.copy', label: localize('unstartedSessionPrompt.copy', "Copy Prompt"), run: () => clipboardService.writeText(recovery.input.inputText) }));
	const noWorkspace = localize('unstartedSessionPrompt.noWorkspace', "No Workspace");
	const workspace = !session || session.isQuickChat?.get() ? noWorkspace : session.workspace.get()?.label ?? noWorkspace;
	const agent = session && (sessionsProvidersService.getProvider(session.providerId, session.sessionId)?.sessionTypes.find(type => type.id === session.sessionType)?.label ?? session.sessionType);
	notificationService.notify({
		severity: error !== undefined ? Severity.Error : Severity.Info,
		message: !agent
			? (error !== undefined ? getUnstartedSessionErrorMessage(error) : localize('unstartedSessionPrompt.notStarted', "The session wasn't started."))
			: error !== undefined
				? localize('unstartedSessionPrompt.failedIn', "Couldn't start the session in {0} with {1}: {2}", workspace, agent, toErrorMessage(error))
				: localize('unstartedSessionPrompt.notStartedIn', "The session in {0} with {1} wasn't started.", workspace, agent),
		actions: { primary: actions },
	});
}

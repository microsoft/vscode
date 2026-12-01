/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IReader } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ISession, SessionStatus } from '../../../services/sessions/common/session.js';

/** Why a session needs the user, most pressing first. */
export const enum SessionNeedsYouReason {
	/** The agent asked a question or waits for an approval. */
	Question = 'question',
	/** The last turn failed. */
	Failed = 'failed',
	/** The agent finished and the user has not read the result. */
	NewResult = 'newResult',
}

/**
 * Whether a session needs the user, and why: the one predicate the Sessions list prototypes share, so that what needs
 * the user is never folded, filtered away by a view or marked done on its own. The real version would also read
 * failing checks, review comments and pull requests ready to merge from `ISessionAttentionService`.
 */
export function getSessionNeedsYou(session: ISession, reader: IReader | undefined): SessionNeedsYouReason | undefined {
	if (session.isArchived.read(reader)) {
		return undefined;
	}
	switch (session.status.read(reader)) {
		case SessionStatus.NeedsInput:
			return SessionNeedsYouReason.Question;
		case SessionStatus.Error:
			return SessionNeedsYouReason.Failed;
		case SessionStatus.Completed:
			return session.isRead.read(reader) ? undefined : SessionNeedsYouReason.NewResult;
		default:
			return undefined;
	}
}

export function getSessionNeedsYouLabel(reason: SessionNeedsYouReason): string {
	switch (reason) {
		case SessionNeedsYouReason.Question: return localize('needsYou.question', "Question");
		case SessionNeedsYouReason.Failed: return localize('needsYou.failed', "Failed");
		case SessionNeedsYouReason.NewResult: return localize('needsYou.newResult', "New result");
	}
}

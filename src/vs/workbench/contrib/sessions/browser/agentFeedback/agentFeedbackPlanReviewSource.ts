/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IPlanReviewFeedbackItem, IPlanReviewFeedbackService, IPlanReviewRelatedFeedbackSource } from '../../../chat/browser/planReviewFeedback/planReviewFeedbackService.js';
import { IAgentFeedbackService } from '../agentFeedback.js';
import { AgentFeedbackState } from '../agentFeedbackModel.js';
import { fromSessionEditorCommentId, getSessionEditorComments, SessionEditorCommentSource } from './sessionEditorComments.js';

/**
 * Makes the agent feedback of a session the related feedback of the plan reviews of that session: the comments on a plan
 * under review are agent feedback, which the agent feedback comment controller shows, and submitting the review includes
 * the session's accepted agent feedback.
 */
export class AgentFeedbackPlanReviewSourceContribution extends Disposable implements IWorkbenchContribution, IPlanReviewRelatedFeedbackSource {

	static readonly ID = 'workbench.contrib.agentFeedbackPlanReviewSource';

	readonly onDidChangeFeedback: Event<void>;

	constructor(
		@IAgentFeedbackService private readonly _agentFeedbackService: IAgentFeedbackService,
		@IPlanReviewFeedbackService planReviewFeedbackService: IPlanReviewFeedbackService,
	) {
		super();
		this.onDidChangeFeedback = Event.signal(Event.any(
			this._agentFeedbackService.onDidChangeFeedback,
			this._agentFeedbackService.onDidChangeFeedbackVisibility,
			this._agentFeedbackService.onDidChangeFeedbackScope,
		));
		this._register(planReviewFeedbackService.registerRelatedFeedbackSource(this));
	}

	takeComments(planUri: URI, sessionResource: URI): IDisposable {
		return this._agentFeedbackService.registerFeedbackResourceScope(planUri, sessionResource);
	}

	getFeedbackIds(sessionResource: URI): readonly string[] {
		return this._getComments(sessionResource).map(comment => comment.id);
	}

	getFeedback(sessionResource: URI): readonly IPlanReviewFeedbackItem[] {
		return this._getComments(sessionResource)
			.filter(comment => comment.source === SessionEditorCommentSource.AgentFeedback && comment.state === AgentFeedbackState.Accepted)
			.map(comment => ({
				id: comment.id,
				resource: comment.resourceUri,
				range: comment.range,
				line: comment.range.startLineNumber,
				column: comment.range.startColumn,
				text: comment.text,
			}));
	}

	removeFeedback(sessionResource: URI, feedbackId: string): void {
		const parsed = fromSessionEditorCommentId(feedbackId);
		if (parsed?.source !== SessionEditorCommentSource.AgentFeedback) {
			return;
		}
		const feedback = this._agentFeedbackService.getFeedback(sessionResource).find(item => item.id === parsed.sourceId);
		if (feedback?.state === AgentFeedbackState.Resolved) {
			this._agentFeedbackService.hideFeedbackInEditor(sessionResource, parsed.sourceId);
		} else {
			this._agentFeedbackService.removeFeedback(sessionResource, parsed.sourceId);
		}
	}

	revealFeedback(sessionResource: URI, item: IPlanReviewFeedbackItem): void {
		void this._agentFeedbackService.revealSessionComment(sessionResource, item.id, item.resource, item.range);
	}

	private _getComments(sessionResource: URI) {
		return getSessionEditorComments(
			sessionResource,
			this._agentFeedbackService.getFeedback(sessionResource),
			undefined,
			this._agentFeedbackService.getVisibleResolvedFeedbackIds(sessionResource),
		);
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IRange, Range } from '../../../../../../editor/common/core/range.js';
import { PlanReviewFeedbackService } from '../../../../chat/browser/planReviewFeedback/planReviewFeedbackService.js';
import { IAgentFeedbackService } from '../../../browser/agentFeedback.js';
import { AgentFeedbackPlanReviewSourceContribution } from '../../../browser/agentFeedback/agentFeedbackPlanReviewSource.js';
import { SessionEditorCommentSource, toSessionEditorCommentId } from '../../../browser/agentFeedback/sessionEditorComments.js';
import { AgentFeedbackKind, AgentFeedbackState, IAgentFeedback } from '../../../browser/agentFeedbackModel.js';

suite('AgentFeedbackPlanReviewSourceContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const planUri = URI.parse('file:///plan.md');
	const sessionResource = URI.parse('test://session/1');

	function feedback(id: string, line: number, state: AgentFeedbackState): IAgentFeedback {
		return { id, text: id, resourceUri: planUri, range: new Range(line, 1, line, 5), sessionResource, kind: AgentFeedbackKind.UserReview, state };
	}

	function setup(items: IAgentFeedback[]) {
		const log: string[] = [];
		const feedbackService = new class extends mock<IAgentFeedbackService>() {
			override readonly onDidChangeFeedback = Event.None;
			override readonly onDidChangeFeedbackVisibility = Event.None;
			override readonly onDidChangeFeedbackScope = Event.None;
			override getFeedback(): readonly IAgentFeedback[] { return items; }
			override getVisibleResolvedFeedbackIds(): ReadonlySet<string> { return new Set(['resolved']); }
			override registerFeedbackResourceScope(resource: URI, session: URI): IDisposable {
				log.push(`scope ${resource.path} -> ${session.toString()}`);
				return toDisposable(() => log.push(`unscope ${resource.path}`));
			}
			override removeFeedback(_session: URI, id: string): void { log.push(`remove ${id}`); }
			override hideFeedbackInEditor(_session: URI, id: string): void { log.push(`hide ${id}`); }
			override async revealSessionComment(_session: URI, id: string, _resource: URI, range: IRange): Promise<void> { log.push(`reveal ${id} at line ${range.startLineNumber}`); }
		}();
		const planReviewService = store.add(new PlanReviewFeedbackService());
		const source = store.add(new AgentFeedbackPlanReviewSourceContribution(feedbackService, planReviewService));
		return { source, planReviewService, log };
	}

	test('takes the comments on the plans under review of its session', () => {
		const { planReviewService, log } = setup([]);
		const review = planReviewService.registerPlanReview(planUri, {
			sessionResource, actions: [], hasOverallFeedback: () => false,
			submitFeedback: async () => true, submitAction: async () => { }, reject: async () => { },
		});

		assert.strictEqual(planReviewService.acceptsComments(planUri), false);
		review.dispose();
		assert.deepStrictEqual(log, ['scope /plan.md -> test://session/1', 'unscope /plan.md']);
	});

	test('submits only accepted agent feedback', () => {
		const { source } = setup([feedback('accepted', 3, AgentFeedbackState.Accepted), feedback('created', 4, AgentFeedbackState.Created), feedback('resolved', 5, AgentFeedbackState.Resolved)]);

		assert.deepStrictEqual(source.getFeedbackIds(sessionResource).length, 3);
		assert.deepStrictEqual(source.getFeedback(sessionResource).map(item => ({ id: item.id, line: item.line, text: item.text })), [
			{ id: toSessionEditorCommentId(SessionEditorCommentSource.AgentFeedback, 'accepted'), line: 3, text: 'accepted' },
		]);
	});

	test('hides resolved feedback instead of removing it, and reveals feedback through the agent feedback service', () => {
		const { source, log } = setup([feedback('accepted', 3, AgentFeedbackState.Accepted), feedback('resolved', 5, AgentFeedbackState.Resolved)]);
		const [accepted] = source.getFeedback(sessionResource);

		source.removeFeedback(sessionResource, toSessionEditorCommentId(SessionEditorCommentSource.AgentFeedback, 'resolved'));
		source.removeFeedback(sessionResource, accepted.id);
		source.removeFeedback(sessionResource, toSessionEditorCommentId(SessionEditorCommentSource.PRReview, 'pr'));
		source.revealFeedback(sessionResource, accepted);

		assert.deepStrictEqual(log, ['hide resolved', 'remove accepted', `reveal ${accepted.id} at line 3`]);
	});
});

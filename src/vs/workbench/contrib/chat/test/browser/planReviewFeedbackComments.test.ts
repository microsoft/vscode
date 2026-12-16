/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { CommentMode, CommentThread, CommentThreadChangedEvent, CommentThreadCollapsibleState } from '../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { ICommentController, ICommentService } from '../../../comments/browser/commentService.js';
import { PlanReviewCommentsContribution } from '../../browser/planReviewFeedback/planReviewFeedbackComments.js';
import { IPlanReviewFeedbackRegistration, IPlanReviewRelatedFeedbackSource, PlanReviewFeedbackService } from '../../browser/planReviewFeedback/planReviewFeedbackService.js';

suite('PlanReviewCommentsContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const planUri = URI.parse('file:///plan.md');
	const sessionResource = URI.parse('test://session/1');

	function setup() {
		const changes: CommentThreadChangedEvent<Range>[] = [];
		let controller: ICommentController | undefined;
		const commentService = new class extends mock<ICommentService>() {
			override readonly onDidDeleteDataProvider = Event.None;
			override registerCommentController(_owner: string, c: ICommentController): void { controller = c; }
			override unregisterCommentController(): void { controller = undefined; }
			override getCommentController(): ICommentController | undefined { return controller; }
			override updateCommentingRanges(): void { }
			override updateComments(_owner: string, event: CommentThreadChangedEvent<Range>): void { changes.push(event); }
		}();
		const model = store.add(createTextModel('# Plan\n\n1. First step\n2. Second step\n', undefined, undefined, planUri));
		const modelService = new class extends mock<IModelService>() {
			override getModel(): ITextModel { return model; }
		}();
		const service = store.add(new PlanReviewFeedbackService());
		const registration: IPlanReviewFeedbackRegistration = {
			sessionResource,
			actions: [],
			hasOverallFeedback: () => false,
			submitFeedback: async () => true,
			submitAction: async () => { },
			reject: async () => { },
		};
		store.add(service.registerPlanReview(planUri, registration));
		const contribution = store.add(new PlanReviewCommentsContribution(commentService, service, modelService));
		return { contribution, service, changes, getController: () => controller };
	}

	async function threadSummary(contribution: PlanReviewCommentsContribution) {
		const info = await contribution.getDocumentComments(planUri);
		return {
			threads: info.threads.map(thread => ({
				isTemplate: thread.isTemplate,
				range: thread.range,
				comments: thread.comments?.map(comment => `${(comment.body as IMarkdownString).value}${comment.mode === CommentMode.Editing ? ' (editing)' : ''}`),
			})),
			commentingRanges: info.commentingRanges.ranges,
		};
	}

	test('shows the comments on a plan as threads and takes new comments on the whole plan', async () => {
		const { contribution, service, getController } = setup();
		service.addFeedbackForRange(planUri, new Range(3, 4, 3, 14), 'Split this');

		assert.strictEqual(getController(), contribution);
		assert.deepStrictEqual(await threadSummary(contribution), {
			threads: [{ isTemplate: false, range: new Range(3, 4, 3, 14), comments: ['Split this'] }],
			commentingRanges: [new Range(1, 1, 5, 1)],
		});
	});

	test('takes no new comments while a related feedback source takes them', async () => {
		const { contribution, service } = setup();
		const log: string[] = [];
		const source: IPlanReviewRelatedFeedbackSource = {
			onDidChangeFeedback: Event.None,
			takeComments: () => toDisposable(() => log.push('released')),
			getFeedbackIds: () => [],
			getFeedback: () => [],
			removeFeedback: () => { },
			revealFeedback: () => { },
		};
		const sourceRegistration = service.registerRelatedFeedbackSource(source);

		assert.deepStrictEqual((await threadSummary(contribution)).commentingRanges, []);
		await contribution.createCommentThreadTemplate(planUri, new Range(3, 1, 3, 2));
		assert.deepStrictEqual((await threadSummary(contribution)).threads, []);

		sourceRegistration.dispose();
		assert.deepStrictEqual(log, ['released']);
		assert.deepStrictEqual((await threadSummary(contribution)).commentingRanges, [new Range(1, 1, 5, 1)]);
	});

	test('a submitted template becomes plan feedback', async () => {
		const { contribution, service, changes } = setup();
		await contribution.createCommentThreadTemplate(planUri, new Range(4, 4, 4, 15));
		const [template] = (await contribution.getDocumentComments(planUri)).threads;
		assert.strictEqual(template.isTemplate, true);

		await contribution.submitCommentThread(template, '  Do this later  ');

		assert.deepStrictEqual(service.getOwnFeedback(planUri).map(f => ({ text: f.text, range: f.range })), [
			{ text: 'Do this later', range: new Range(4, 4, 4, 15) },
		]);
		assert.deepStrictEqual(changes.map(change => `added ${change.added.length}, removed ${change.removed.length}`), ['added 1, removed 0', 'added 0, removed 1']);
		assert.deepStrictEqual((await threadSummary(contribution)).threads.map(thread => thread.comments), [['Do this later']]);
	});

	test('edits, deletes and reveals plan feedback', async () => {
		const { contribution, service } = setup();
		const feedbackId = service.addFeedbackForRange(planUri, new Range(3, 1, 3, 5), 'Original');
		const [thread] = (await contribution.getDocumentComments(planUri)).threads as CommentThread<Range>[];

		contribution.editComment(thread);
		assert.deepStrictEqual((await threadSummary(contribution)).threads[0].comments, ['Original (editing)']);
		contribution.finishEditing(thread, undefined);
		assert.deepStrictEqual(service.getOwnFeedback(planUri).map(f => f.text), ['Original']);

		contribution.editComment(thread);
		contribution.finishEditing(thread, 'Changed');
		assert.deepStrictEqual((await threadSummary(contribution)).threads[0].comments, ['Changed']);

		const revealed: (CommentThreadCollapsibleState | undefined)[] = [];
		store.add(thread.onDidChangeCollapsibleState(state => revealed.push(state)));
		service.setNavigationAnchor(planUri, undefined);
		assert.strictEqual(service.getNextFeedback(planUri, true)?.id, feedbackId);
		assert.deepStrictEqual(revealed, [CommentThreadCollapsibleState.Expanded]);

		contribution.deleteComment(thread);
		assert.deepStrictEqual(service.getOwnFeedback(planUri), []);
		assert.deepStrictEqual((await threadSummary(contribution)).threads, []);
		assert.strictEqual((thread as CommentThread<Range> & { isDisposed: boolean }).isDisposed, true);
	});
});

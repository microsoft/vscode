/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRange } from '../../../../../editor/common/core/range.js';
import { Comment, CommentReaction, CommentThread, CommentThreadCollapsibleState } from '../../../../../editor/common/languages.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { CommentService, ICommentController, ICommentInfo, ICommentService } from '../../browser/commentService.js';
import { CommentThreadsView } from '../../browser/commentThreadsView.js';

suite('CommentThreadsView', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const resource = URI.parse('file:///doc.md');
	const range: IRange = { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 5 };

	function createThread(threadId: string, comments: Comment[], isTemplate = false): CommentThread<IRange> {
		return new class extends mock<CommentThread<IRange>>() {
			override readonly threadId = threadId;
			override readonly resource = resource.toString();
			override readonly range = range;
			override comments = comments;
			override readonly isTemplate = isTemplate;
			override readonly isDisposed = false;
			override readonly canReply = true;
			override readonly label = undefined;
			override readonly contextValue = undefined;
			override readonly state = undefined;
			override readonly collapsibleState = CommentThreadCollapsibleState.Expanded;
			override readonly onDidChangeComments = Event.None;
			override readonly onDidChangeLabel = Event.None;
			override readonly onDidChangeState = Event.None;
			override readonly onDidChangeCanReply = Event.None;
			override readonly onDidChangeCollapsibleState = Event.None;
			override isDocumentCommentThread(): this is CommentThread<IRange> { return true; }
		}();
	}

	function createView(pickLabel?: string) {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService({}, disposables);
		const picked: string[][] = [];
		instantiationService.stub(IQuickInputService, 'pick', async (items: IQuickPickItem[]) => { picked.push(items.map(item => item.label)); return items.find(item => item.label === pickLabel); });
		const service = disposables.add(instantiationService.createInstance(CommentService));
		instantiationService.stub(ICommentService, service);
		service.enableCommenting(true);
		const reactions: CommentReaction[] = [{ label: '+1', count: 2, hasReacted: false }, { label: 'heart', count: 0, hasReacted: false }];
		const threads = [
			createThread('reviewed', [{ uniqueIdInThread: 1, body: new MarkdownString('Rename **this**'), userName: 'Ada', commentReactions: reactions }]),
			createThread('draft', [], true),
		];
		const submitted: { threadId: string; text: string }[] = [];
		const toggled: string[] = [];
		const templateRanges: (IRange | undefined)[] = [];
		service.registerCommentController('test', new class extends mock<ICommentController>() {
			override readonly id = 'test';
			override readonly label = 'Test';
			override readonly features = { reactionHandler: true };
			override async toggleReaction(_uri: URI, _thread: CommentThread, _comment: Comment, reaction: CommentReaction): Promise<void> {
				toggled.push(reaction.label!);
			}
			override getDocumentComments(): Promise<ICommentInfo> {
				return Promise.resolve({ uniqueOwner: 'test', label: 'Test', threads, commentingRanges: { resource, ranges: [range], fileComments: false } });
			}
			override getSubmitCommentThreadLabel(thread: CommentThread): string {
				return thread.isTemplate ? 'Add Comment' : 'Reply';
			}
			override async submitCommentThread(thread: CommentThread, text: string): Promise<void> {
				submitted.push({ threadId: thread.threadId, text });
			}
			override async createCommentThreadTemplate(_resource: unknown, templateRange: IRange | undefined): Promise<void> {
				templateRanges.push(templateRange);
				const template = createThread('new', [], true);
				threads.push(template);
				service.updateComments('test', { added: [template], removed: [], changed: [], pending: [] });
			}
		});
		const view = disposables.add(instantiationService.createInstance(CommentThreadsView, resource));
		return { view, submitted, toggled, service, threads, templateRanges, picked };
	}

	test('shows the threads that have comments, with the reply action of their controller', async () => {
		const { view } = createView();
		await Event.toPromise(view.onDidChange);

		assert.deepStrictEqual({
			canCreateThread: view.snapshot.canCreateThread,
			threads: view.snapshot.threads.map(thread => ({
				id: thread.id,
				range: thread.range,
				comments: thread.comments.map(comment => `${comment.author}: ${comment.body}`),
				replyActions: thread.replyActions.map(action => action.label),
			})),
		}, {
			canCreateThread: true,
			threads: [{ id: 'test::reviewed', range, comments: ['Ada: Rename **this**'], replyActions: ['Reply'] }],
		});
	});

	test('runs the actions of a thread, and starts a thread with the primary action of a new thread', async () => {
		const { view, submitted } = createView();
		await Event.toPromise(view.onDidChange);

		await view.runAction(view.snapshot.threads[0].replyActions[0].id, 'Done');
		await view.createThread(range, 'Why?');

		assert.deepStrictEqual(submitted, [{ threadId: 'reviewed', text: 'Done' }, { threadId: 'new', text: 'Why?' }]);
	});

	test('renders bodies and reactions like the comment widget, with actions that keep their ids', async () => {
		const { view, toggled, service, threads } = createView();
		await Event.toPromise(view.onDidChange);
		const comment = view.snapshot.threads[0].comments[0];
		const ids = [...comment.reactionPicker.map(reaction => reaction.toggleActionId), comment.openLinkActionId, ...view.snapshot.threads[0].replyActions.map(action => action.id)];

		await view.runAction(comment.reactions[0].toggleActionId!, undefined);
		const update = Event.toPromise(view.onDidChange);
		service.updateComments('test', { added: [], removed: [], changed: [threads[0]], pending: [] });
		await update;
		const updated = view.snapshot.threads[0].comments[0];

		assert.deepStrictEqual({
			renderedBody: /<strong>this<\/strong>/.test(comment.renderedBody),
			reactions: comment.reactions.map(reaction => `${reaction.label} ${reaction.count}`),
			picker: comment.reactionPicker.map(reaction => reaction.label),
			toggled,
			sameIds: [...updated.reactionPicker.map(reaction => reaction.toggleActionId), updated.openLinkActionId, ...view.snapshot.threads[0].replyActions.map(action => action.id)],
		}, {
			renderedBody: true,
			reactions: ['+1 2'],
			picker: ['+1', 'heart'],
			toggled: ['+1'],
			sameIds: ids,
		});
	});

	test('clips a selection to the commenting range it intersects, like the code editor', async () => {
		const { view, templateRanges } = createView();
		await Event.toPromise(view.onDidChange);

		await view.createThread({ startLineNumber: 1, startColumn: 3, endLineNumber: 3, endColumn: 2 }, 'Whole section?');

		assert.deepStrictEqual(templateRanges.map(r => r && { ...r }), [{ startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 5 }]);
	});

	test('fails to run an action that is gone, so that the editor keeps the draft', async () => {
		const { view, submitted } = createView();
		await Event.toPromise(view.onDidChange);

		await assert.rejects(() => view.runAction('test::gone:reply:0', 'Draft'));
		assert.deepStrictEqual(submitted, []);
	});

	test('reveals a thread that is requested to be revealed, also once its controller shows it', async () => {
		const { view, service, threads } = createView();
		await Event.toPromise(view.onDidChange);
		const revealed: string[] = [];
		store.add(view.onDidRevealThread(id => revealed.push(id)));

		service.requestRevealThread({ resource, threadId: 'reviewed' });
		service.requestRevealThread({ resource: URI.parse('file:///other.md'), threadId: 'reviewed' });
		view.revealThread('later');
		const later = createThread('later', [{ uniqueIdInThread: 1, body: 'Soon', userName: 'Ben' }]);
		threads.push(later);
		const update = Event.toPromise(view.onDidChange);
		service.updateComments('test', { added: [later], removed: [], changed: [], pending: [] });
		await update;

		assert.deepStrictEqual(revealed, ['test::reviewed', 'test::later']);
	});

	test('offers a target for comments that no controller shows next to the controllers', async () => {
		const { view, submitted, picked } = createView('Feedback');
		await Event.toPromise(view.onDidChange);
		const created: string[] = [];
		const target = { label: 'Feedback', create: (_range: IRange, text: string) => created.push(text) };

		await view.createThread(range, 'Picked', target);
		await view.createThread({ startLineNumber: 9, startColumn: 1, endLineNumber: 9, endColumn: 2 }, 'Only target', target);

		assert.deepStrictEqual({ picked, created, submitted }, { picked: [['Test', 'Feedback']], created: ['Picked', 'Only target'], submitted: [] });
	});
});
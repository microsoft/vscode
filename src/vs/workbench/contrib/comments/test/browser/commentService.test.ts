/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRange } from '../../../../../editor/common/core/range.js';
import { Comment, CommentReaction, CommentThread } from '../../../../../editor/common/languages.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryServiceShape } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { CommentService, ICommentController } from '../../browser/commentService.js';
import { COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING } from '../../common/commentsConfiguration.js';

suite('CommentService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(options?: { reaction?: Promise<void>; threadStyle?: string }) {
		const events: { eventName: string | undefined; data: unknown }[] = [];
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING]: options?.threadStyle ?? 'floating' }));
		instantiationService.stub(ITelemetryService, new class extends NullTelemetryServiceShape {
			override publicLog2(eventName?: string, data?: object) {
				events.push({ eventName, data });
			}
		});
		const service = disposables.add(instantiationService.createInstance(CommentService));
		service.registerCommentController('review-github.vscode-pull-request-github', new class extends mock<ICommentController>() {
			override readonly id = 'github-review';
			override readonly extensionId = 'github.vscode-pull-request-github';
			override toggleReaction() {
				return options?.reaction ?? Promise.resolve();
			}
		});
		service.registerCommentController('agentFeedback', new class extends mock<ICommentController>() {
			override readonly id = 'agentFeedback';
		});
		return { service, events };
	}

	test('logs a comment action with the thread style and the provider of the comments', () => {
		const { service, events } = createService();
		service.logCommentAction('review-github.vscode-pull-request-github', 'submit', 2);
		service.logCommentAction('agentFeedback', 'startThread', 0);

		assert.deepStrictEqual(events, [
			{ eventName: 'comments/action', data: { action: 'submit', threadStyle: 'floating', commentCount: 2, extensionId: 'github.vscode-pull-request-github', controllerId: 'github-review' } },
			{ eventName: 'comments/action', data: { action: 'startThread', threadStyle: 'floating', commentCount: 0, extensionId: '', controllerId: 'agentFeedback' } },
		]);
	});

	test('logs a setting value that is not a thread style as the inline style, which threads are then shown in', () => {
		const { service, events } = createService({ threadStyle: 'notAStyle' });
		service.logCommentAction('agentFeedback', 'submit', 1);

		assert.deepStrictEqual(events.map(event => event.data), [
			{ action: 'submit', threadStyle: 'inline', commentCount: 1, extensionId: '', controllerId: 'agentFeedback' },
		]);
	});

	test('logs a reaction once the controller has toggled it', async () => {
		const reaction = new DeferredPromise<void>();
		const { service, events } = createService({ reaction: reaction.p });
		const thread = new class extends mock<CommentThread<IRange>>() {
			override readonly comments: Comment[] = [{ body: 'A comment', uniqueIdInThread: 1, userName: 'Reviewer' }];
		};
		const toggled = service.toggleReaction('review-github.vscode-pull-request-github', URI.file('/file.ts'), thread, thread.comments[0], new class extends mock<CommentReaction>() { });
		await timeout(0);
		const whileToggling = events.map(event => event.data);
		reaction.complete();
		await toggled;

		assert.deepStrictEqual({ whileToggling, afterwards: events.map(event => event.data) }, {
			whileToggling: [],
			afterwards: [{ action: 'react', threadStyle: 'floating', commentCount: 1, extensionId: 'github.vscode-pull-request-github', controllerId: 'github-review' }],
		});
	});
});

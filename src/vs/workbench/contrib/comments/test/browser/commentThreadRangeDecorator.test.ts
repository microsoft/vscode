/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { CommentThread, CommentThreadCollapsibleState } from '../../../../../editor/common/languages.js';
import { withTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { ICommentInfo, ICommentService } from '../../browser/commentService.js';
import { CommentThreadRangeDecorator } from '../../browser/commentThreadRangeDecorator.js';

suite('CommentThreadRangeDecorator', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes the listener of a comment thread once when the thread is collapsed', () => {
		withTestCodeEditor('first line\nsecond line', {}, editor => {
			const decorator = store.add(new CommentThreadRangeDecorator(upcastPartial<ICommentService>({
				onDidChangeCurrentCommentThread: Event.None,
				onDidUpdateCommentThreads: Event.None
			})));
			const events: string[] = [];
			const listeners: ((state: CommentThreadCollapsibleState) => unknown)[] = [];
			const thread = upcastPartial<CommentThread>({
				range: new Range(1, 1, 2, 5),
				onDidChangeCollapsibleState: listener => {
					const id = listeners.push(listener);
					events.push(`add ${id}`);
					return { dispose: () => { events.push(`dispose ${id}`); } };
				}
			});

			decorator.update(editor, [upcastPartial<ICommentInfo>({ threads: [thread] })]);
			listeners[0](CommentThreadCollapsibleState.Collapsed);
			decorator.dispose();

			assert.deepStrictEqual(events, ['add 1', 'dispose 1', 'add 2', 'dispose 2']);
		});
	});
});

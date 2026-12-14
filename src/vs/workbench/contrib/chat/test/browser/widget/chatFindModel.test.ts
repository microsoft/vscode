/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ChatFindModel } from '../../../browser/widget/chatFind/chatFindModel.js';
import { ChatTreeItem } from '../../../browser/chat.js';
import { IChatRequestViewModel } from '../../../common/model/chatViewModel.js';

/** Builds a minimal fake request item satisfying `isRequestVM` (`'message' in item`). */
function fakeRequest(id: string, messageText: string): ChatTreeItem {
	return { id, message: {}, messageText } as unknown as ChatTreeItem;
}

/** Builds a minimal fake response item satisfying `isResponseVM` (`typeof item.setVote !== 'undefined'`). */
function fakeResponse(id: string, value: unknown[], errorDetails?: { message: string; responseIsFiltered?: boolean }, codeCitations?: unknown[]): ChatTreeItem {
	const response = { value };
	return {
		id,
		setVote: () => { },
		response,
		errorDetails,
		codeCitations,
		isCanceled: false,
		// Error details only render for a final, uncanceled response; see `isErrorDetailsRendered`.
		model: { response, entireResponse: response },
	} as unknown as ChatTreeItem;
}

function markdown(text: string) {
	return { kind: 'markdownContent', content: new MarkdownString(text) };
}

function inlineReference(path: string) {
	return { kind: 'inlineReference', inlineReference: URI.file(path) };
}

function thinking(text: string) {
	return { kind: 'thinking', value: text };
}

function toolInvocation(invocationMessage: string, pastTenseMessage?: string, isComplete = true) {
	return { kind: 'toolInvocationSerialized', invocationMessage, pastTenseMessage, toolSpecificData: undefined, resultDetails: undefined, isComplete };
}

suite('ChatFindModel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a strict prepend reads each completed row only once for the same query and options', () => {
		const reads: string[] = [];
		function row(id: string) {
			return upcastPartial<IChatRequestViewModel>({
				id, dataId: id, isComplete: true, message: { text: '', parts: [] },
				get messageText() { reads.push(id); return 'needle'; },
			});
		}
		const items = [row('3')];
		const model = store.add(new ChatFindModel(() => items));
		const options = { isRegex: false, matchCase: false, wholeWord: false };
		model.setQuery('needle', options);
		items.unshift(row('2'));
		model.recompute();
		items.unshift(row('1'));
		model.recompute();
		assert.deepStrictEqual({ reads, matches: model.matches.map(m => m.itemId) }, { reads: ['3', '2', '1'], matches: ['3', '2', '1'] });
	});

	test('rescans live, versioned, replaced and renderer-invalidated rows and changed options', () => {
		let version = 0;
		let complete = false;
		let text = 'Needle';
		const row = () => upcastPartial<IChatRequestViewModel>({
			id: 'row', message: { text: '', parts: [] },
			get dataId() { return String(version); },
			get isComplete() { return complete; },
			get messageText() { return text; },
		});
		let item = row();
		const model = store.add(new ChatFindModel(() => [item]));
		const options = { isRegex: false, matchCase: true, wholeWord: false };
		model.setQuery('needle', options);
		const counts = [model.matches.length];
		const refresh = () => { model.recompute(); counts.push(model.matches.length); };
		text = 'needle';
		refresh();
		complete = true;
		refresh();
		text = 'Needle';
		version++;
		refresh();
		text = 'needle needle';
		item = row();
		refresh();
		text = 'Needle Needle';
		model.invalidateRenderedRow(item);
		refresh();
		model.setQuery('needle', { ...options, matchCase: false });
		counts.push(model.matches.length);
		assert.deepStrictEqual(counts, [0, 1, 1, 0, 2, 0, 2]);
	});

	test('finds matches across a user request and response markdown', () => {
		const items = [
			fakeRequest('req1', 'How do I sort an array in Python?'),
			fakeResponse('resp1', [markdown('You can use `sorted(array)` to sort an **array** in Python.')]),
		];
		const model = new ChatFindModel(() => items);
		model.setQuery('array', { isRegex: false, matchCase: false, wholeWord: false });

		// One "array" in the request, two in the response markdown text. Navigation runs newest
		// first, so the response's matches come before the request's, in reverse order.
		assert.deepStrictEqual(model.matches.map(match => ({ itemId: match.itemId, occurrenceIndex: match.occurrenceIndex })), [
			{ itemId: 'resp1', occurrenceIndex: 1 },
			{ itemId: 'resp1', occurrenceIndex: 0 },
			{ itemId: 'req1', occurrenceIndex: 0 },
		]);
		model.dispose();
	});

	test('indexes a model router decision drawn as a card, and no other notification', () => {
		const decision = { title: 'Sent to Haiku', reason: new MarkdownString('It matches the **quick** route.'), routes: [{ route: 'quick', model: 'Haiku', percent: 100 }, { route: 'write', model: 'Sonnet', percent: 0 }], usedRoute: 'quick', matchDecided: true, commands: [] };
		const items = [
			fakeResponse('resp1', [{ kind: 'systemNotification', presentation: 'modelRouterDecision', content: new MarkdownString('Sent to Haiku, and all the rest of the turn\'s text, with Sonnet'), modelRouterDecision: decision }]),
			fakeResponse('resp2', [{ kind: 'systemNotification', content: new MarkdownString('Haiku finished') }]),
		];
		const model = new ChatFindModel(() => items);
		const count = (query: string) => {
			model.setQuery(query, { isRegex: false, matchCase: false, wholeWord: false });
			return model.matches.map(match => match.itemId).join(' ');
		};

		// The heading and the model of the shown route, and not the route under the fold.
		assert.deepStrictEqual([count('Haiku'), count('Sonnet')], ['resp1 resp1', '']);
		model.dispose();
	});

	test('does not index reasoning or tool invocations', () => {
		// Where a tool renders is decided during rendering, and reasoning bodies are built on
		// expansion, so indexing either makes the count depend on how far the transcript has drawn.
		const items = [
			fakeResponse('resp1', [
				thinking('I should check the needle in this haystack first.'),
				toolInvocation('Searching for needle in files', 'Searched for needle in files'),
				markdown('A needle in the response body.'),
			]),
		];
		const model = new ChatFindModel(() => items);
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });

		assert.strictEqual(model.matches.length, 1, 'only the rendered markdown is indexed');
		assert.strictEqual(model.matches[0].itemId, 'resp1');
		model.dispose();
	});

	test('match count does not change when the renderer marks a tool as grouped', () => {
		// `isAttachedToThinking` is assigned while rendering; the index must not read it, or the
		// count would drop as rows draw and navigation would target vanishing matches.
		const tool = toolInvocation('Searching needle', 'Searched needle') as Record<string, unknown>;
		const items = [fakeResponse('resp1', [tool, markdown('needle in prose')])];
		const model = new ChatFindModel(() => items);

		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });
		const before = model.matches.length;

		tool.isAttachedToThinking = true;
		model.recompute();

		assert.strictEqual(model.matches.length, before, 'count is stable across render-time flags');
		model.dispose();
	});

	test('does not index error details the renderer replaces or omits', () => {
		// Canceled responses drop the error part, and the quota/rate-limit variants render fixed
		// copy instead of the message, so indexing it would count unreachable matches.
		const canceled = fakeResponse('resp1', [], { message: 'needle failure' }) as unknown as Record<string, unknown>;
		canceled.isCanceled = true;
		const quota = fakeResponse('resp2', [], { message: 'needle failure' }) as unknown as Record<string, unknown>;
		(quota.errorDetails as Record<string, unknown>).isQuotaExceeded = true;

		for (const item of [canceled, quota]) {
			const model = new ChatFindModel(() => [item as unknown as ChatTreeItem]);
			model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });
			assert.strictEqual(model.matches.length, 0);
			model.dispose();
		}
	});

	test('caps the total match count, keeping the newest', () => {
		// Two segments that each exceed the cap on their own: the total must still be bounded,
		// and truncation must drop the oldest rather than the most recent.
		const many = new Array(9000).fill('needle').join(' ');
		const items = [
			fakeResponse('resp1', [markdown(many)]),
			fakeResponse('resp2', [markdown(many)]),
		];
		const model = new ChatFindModel(() => items);
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });

		assert.strictEqual(model.matches.length, 9999);
		assert.strictEqual(model.matches[0].itemId, 'resp2', 'navigation starts at the newest match');
		assert.strictEqual(model.matches[0].occurrenceIndex, 8999, 'and at that response\'s newest occurrence');
		model.dispose();
	});

	test('a single over-limit segment keeps its newest occurrences', () => {
		// Truncating a segment from the front would retain occurrences 0..9998 and drop the very
		// matches navigation reaches first.
		const items = [fakeResponse('resp1', [markdown(new Array(10_500).fill('needle').join(' '))])];
		const model = new ChatFindModel(() => items);
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });

		assert.deepStrictEqual({
			total: model.matches.length,
			newest: model.matches[0].occurrenceIndex,
			oldest: model.matches[model.matches.length - 1].occurrenceIndex,
		}, {
			total: 9999,
			newest: 10_499,
			oldest: 501,
		});
		model.dispose();
	});

	test('starts at the match nearest the viewport rather than the end of the transcript', () => {
		// Most of a chat is in the past, so Find starts from what the user is looking at.
		const items = [
			fakeResponse('resp1', [markdown('needle one')]),
			fakeResponse('resp2', [markdown('needle two')]),
			fakeResponse('resp3', [markdown('needle three')]),
		];
		const model = new ChatFindModel(() => items, () => 'resp2');
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });

		assert.deepStrictEqual({
			order: model.matches.map(match => match.itemId),
			activeIndex: model.activeIndex,
			activeItemId: model.activeMatch?.itemId,
		}, {
			order: ['resp3', 'resp2', 'resp1'],
			activeIndex: 1,
			activeItemId: 'resp2',
		});
		model.dispose();
	});

	test('falls back to the newest match when every match is below the viewport', () => {
		const items = [
			fakeResponse('resp1', [markdown('no match here')]),
			fakeResponse('resp2', [markdown('needle two')]),
			fakeResponse('resp3', [markdown('needle three')]),
		];
		const model = new ChatFindModel(() => items, () => 'resp1');
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });

		assert.strictEqual(model.activeMatch?.itemId, 'resp3');
		model.dispose();
	});

	test('re-seeds from the viewport when a new query has no surviving anchor', () => {
		let anchorItemId = 'resp3';
		const items = [
			fakeResponse('resp1', [markdown('alpha beta')]),
			fakeResponse('resp2', [markdown('alpha beta')]),
			fakeResponse('resp3', [markdown('alpha beta')]),
		];
		const model = new ChatFindModel(() => items, () => anchorItemId);

		model.setQuery('alpha', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.activeMatch?.itemId, 'resp3');

		anchorItemId = 'resp1';
		model.setQuery('beta', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.activeMatch?.itemId, 'resp1', 'the new query starts from the moved viewport');
		model.dispose();
	});

	test('indexes a completed Copilot Fusion run in the order the renderer draws it, around the answer found before session outcomes move', () => {
		const pass = (phaseId: string, phaseStatus?: 'failed') => ({ kind: 'toolInvocationSerialized', toolCallId: phaseId, invocationMessage: phaseId, isComplete: true, toolSpecificData: { kind: 'subagent', ...(phaseStatus ? { phaseStatus } : {}), fusionPass: { fusionId: 'run', phaseId, scope: 'root' } } });
		const outcome = { kind: 'toolInvocationSerialized', toolCallId: 'created', toolId: 'create_session', invocationMessage: 'created', isComplete: true, toolSpecificData: { kind: 'sessionCreated', openLink: 'agent-host-session://local/created', label: 'Created session' } };
		// Rendered as [references, draft, revision, needle partial, needle answer, reasoning, needle summary, created session].
		const items = [{ ...fakeResponse('resp1', [pass('draft'), markdown('needle answer'), outcome, thinking('Reasoning'), markdown('needle summary'), pass('revision', 'failed'), markdown('needle partial')]), isComplete: true } as unknown as ChatTreeItem];
		const model = new ChatFindModel(() => items);
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });

		assert.deepStrictEqual(model.matches.map(match => match.partIndex).sort((a, b) => a - b), [3, 4, 6]);
		model.dispose();
	});

	test('tracks occurrences across response parts merged by the renderer', () => {
		const items = [fakeResponse('resp1', [markdown('first needle '), markdown('second needle')])];
		const model = new ChatFindModel(() => items);
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });

		assert.deepStrictEqual(model.matches.map(match => ({
			partIndex: match.partIndex,
			occurrenceIndex: match.occurrenceIndex,
		})), [
			{ partIndex: 1, occurrenceIndex: 1 },
			{ partIndex: 1, occurrenceIndex: 0 },
		]);
		model.dispose();
	});

	test('does not index markdown link targets, which never render as text', () => {
		// Reproduces a real transcript: a response listing edited files as markdown links whose
		// targets repeat the branch name. Only the link label is rendered, so counting the target
		// inflates the total with matches navigation can never reach.
		const items = [
			fakeRequest('req1', 'Change port to 1242'),
			fakeResponse('resp1', [markdown([
				'Changes include:',
				'',
				'- Added [src/](/Users/me/simple-server.worktrees/change-port-to-1242/src)',
				'- Added [index.html](/Users/me/simple-server.worktrees/change-port-to-1242/index.html)',
				'- Added [dist/](/Users/me/simple-server.worktrees/change-port-to-1242/.gitignore)',
			].join('\n'))]),
		];
		const model = new ChatFindModel(() => items);
		model.setQuery('chang', { isRegex: false, matchCase: false, wholeWord: false });

		// "Change port to 1242" and "Changes include:" — not the three link targets.
		assert.deepStrictEqual(model.matches.map(match => match.itemId), ['resp1', 'req1']);
		model.dispose();
	});

	test('still indexes the visible label of a link inside a list item', () => {
		const items = [fakeResponse('resp1', [markdown('- Added [needle.ts](/some/path/needle.ts)')])];
		const model = new ChatFindModel(() => items);
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });

		assert.strictEqual(model.matches.length, 1, 'the label renders, so it stays findable');
		model.dispose();
	});

	test('does not fuse parts the renderer merges into one block', () => {
		// An inline reference splits the surrounding markdown into three parts that render as one
		// line. Concatenating their trimmed text would index `Seefoo.tsfor details`, hiding the
		// sentence that is actually on screen.
		const items = [fakeResponse('resp1', [
			markdown('See '),
			inlineReference('/repo/foo.ts'),
			markdown(' for details'),
		])];
		const model = new ChatFindModel(() => items);

		model.setQuery('See foo.ts for details', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.matches.length, 1, 'the rendered sentence is findable');

		model.setQuery('foo.tsfor', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.matches.length, 0, 'the fused text never existed on screen');
		model.dispose();
	});

	test('keeps a paragraph break between parts that render as separate blocks', () => {
		const items = [fakeResponse('resp1', [markdown('first para\n\n'), markdown('second para')])];
		const model = new ChatFindModel(() => items);

		model.setQuery('para second', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.matches.length, 0, 'a block boundary is not a space');
		model.dispose();
	});

	test('does not index a filtered response, whose content the renderer drops', () => {
		// A filtered response renders only its error message; the references slot, the body and
		// the citations are all dropped, so indexing the body counts unreachable matches.
		const items = [fakeResponse(
			'resp1',
			[markdown('needle in the body')],
			{ message: 'Sorry, the response was filtered', responseIsFiltered: true },
		)];
		const model = new ChatFindModel(() => items);

		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.matches.length, 0);
		model.dispose();
	});

	test('still indexes the error message of a filtered response, which does render', () => {
		const items = [fakeResponse(
			'resp1',
			[markdown('needle in the body')],
			{ message: 'Sorry, the needle was filtered', responseIsFiltered: true },
		)];
		const model = new ChatFindModel(() => items);

		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });

		assert.deepStrictEqual(model.matches.map(match => ({
			partIndex: match.partIndex,
			scopeStartPartIndex: match.scopeStartPartIndex,
		})), [
			// Row-level text starts at 0: nothing of the response body precedes it.
			{ partIndex: -1, scopeStartPartIndex: 0 },
		]);
		model.dispose();
	});

	test('respects case sensitivity', () => {
		const items = [fakeResponse('resp1', [markdown('Needle and needle and NEEDLE')])];
		const model = new ChatFindModel(() => items);

		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.matches.length, 3);

		model.setQuery('needle', { isRegex: false, matchCase: true, wholeWord: false });
		assert.strictEqual(model.matches.length, 1);
		model.dispose();
	});

	test('respects whole word', () => {
		const items = [fakeResponse('resp1', [markdown('cat concatenate cat')])];
		const model = new ChatFindModel(() => items);

		model.setQuery('cat', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.matches.length, 3);

		model.setQuery('cat', { isRegex: false, matchCase: false, wholeWord: true });
		assert.strictEqual(model.matches.length, 2);
		model.dispose();
	});

	test('supports regular expressions', () => {
		const items = [fakeResponse('resp1', [markdown('foo1 foo2 bar3')])];
		const model = new ChatFindModel(() => items);

		model.setQuery('foo\\d', { isRegex: true, matchCase: false, wholeWord: false });
		assert.strictEqual(model.matches.length, 2);
		model.dispose();
	});

	test('reports invalid regex without throwing', () => {
		const items = [fakeResponse('resp1', [markdown('some text')])];
		const model = new ChatFindModel(() => items);

		model.setQuery('([', { isRegex: true, matchCase: false, wholeWord: false });
		assert.strictEqual(model.isInvalidRegex, true);
		assert.strictEqual(model.matches.length, 0);
		model.dispose();
	});

	test('next/previous wrap around', () => {
		const items = [fakeResponse('resp1', [markdown('a a a')])];
		const model = new ChatFindModel(() => items);
		model.setQuery('a', { isRegex: false, matchCase: false, wholeWord: false });

		assert.strictEqual(model.matches.length, 3);
		assert.strictEqual(model.activeIndex, 0);

		model.next();
		assert.strictEqual(model.activeIndex, 1);
		model.next();
		assert.strictEqual(model.activeIndex, 2);
		model.next();
		assert.strictEqual(model.activeIndex, 0, 'wraps to first match');

		model.previous();
		assert.strictEqual(model.activeIndex, 2, 'wraps to last match');
		model.dispose();
	});

	test('clearing the query clears matches', () => {
		const items = [fakeResponse('resp1', [markdown('needle')])];
		const model = new ChatFindModel(() => items);
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.matches.length, 1);

		model.setQuery('', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.matches.length, 0);
		assert.strictEqual(model.activeIndex, -1);
		model.dispose();
	});

	test('includes error details as a searchable part', () => {
		const items = [fakeResponse('resp1', [], { message: 'Request failed: needle not found' })];
		const model = new ChatFindModel(() => items);
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });

		assert.strictEqual(model.matches.length, 1);
		assert.strictEqual(model.matches[0].partIndex, -1);
		model.dispose();
	});

	test('scopes error-detail matches past code citations as well as the response body', () => {
		// The same word appears in the body and in the error, so the error match must not be
		// resolved against the body or citation occurrences when it is revealed.
		const items = [fakeResponse('resp1', [markdown('needle in the body')], { message: 'failed: needle' }, [{ value: 'cite' }])];
		const model = new ChatFindModel(() => items);
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });

		assert.deepStrictEqual(model.matches.map(match => ({
			partIndex: match.partIndex,
			scopeStartPartIndex: match.scopeStartPartIndex,
			occurrenceIndex: match.occurrenceIndex,
		})), [
			{ partIndex: -1, scopeStartPartIndex: 3, occurrenceIndex: 0 },
			{ partIndex: 1, scopeStartPartIndex: undefined, occurrenceIndex: 0 },
		]);
		model.dispose();
	});

	test('preserves the active match anchor across recompute (e.g. streaming updates)', () => {
		let items: ChatTreeItem[] = [fakeResponse('resp1', [markdown('alpha needle beta')])];
		const model = new ChatFindModel(() => items);
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.matches.length, 1);
		const anchoredMatch = model.activeMatch;
		assert.ok(anchoredMatch);

		// Simulate a streaming update that adds more content before the match.
		items = [fakeResponse('resp1', [markdown('prefix content'), markdown('alpha needle beta')])];
		model.recompute();

		assert.strictEqual(model.matches.length, 1);
		assert.strictEqual(model.activeIndex, 0);
		assert.strictEqual(model.matches[0].itemId, anchoredMatch!.itemId);
		assert.strictEqual(model.matches[0].partIndex, 1);
		model.dispose();
	});

	test('disposing the model does not throw and stops further use', () => {
		const items = [fakeResponse('resp1', [markdown('needle')])];
		const model = new ChatFindModel(() => items);
		model.setQuery('needle', { isRegex: false, matchCase: false, wholeWord: false });
		assert.strictEqual(model.matches.length, 1);
		model.dispose();
		// clear() after dispose should be a safe no-op (no listeners are dispatched).
		model.clear();
		assert.strictEqual(model.matches.length, 0);
	});
});

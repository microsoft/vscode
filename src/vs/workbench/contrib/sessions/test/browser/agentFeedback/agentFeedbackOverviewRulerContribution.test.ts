/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../../base/common/event.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { createTestCodeEditor } from '../../../../../../editor/test/browser/testCodeEditor.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IAgentFeedbackChangeEvent, IAgentFeedbackService } from '../../../browser/agentFeedback.js';
import { AgentFeedbackOverviewRulerContribution } from '../../../browser/agentFeedback/agentFeedbackOverviewRulerContribution.js';
import { AgentFeedbackKind, AgentFeedbackState, IAgentFeedback } from '../../../browser/agentFeedbackModel.js';

suite('AgentFeedbackOverviewRulerContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const a = URI.parse('test://session/a');
	const b = URI.parse('test://session/b');

	function createRuler() {
		const model = store.add(createTextModel('one\ntwo\nthree'));
		const editor = store.add(createTestCodeEditor(model));
		const feedback = store.add(new Emitter<IAgentFeedbackChangeEvent>());
		const visibility = store.add(new Emitter<URI>());
		const scope = store.add(new Emitter<void>());
		const visible = new Set<string>();
		const item = (sessionResource: URI, line: number, state = AgentFeedbackState.Accepted): IAgentFeedback => ({
			id: `comment-${line}`, text: 'Review', sessionResource, resourceUri: model.uri,
			range: new Range(line, 1, line, 2), kind: AgentFeedbackKind.UserReview, state,
		});
		const items = [item(a, 1), item(a, 2, AgentFeedbackState.Resolved), item(b, 3)];
		const service = new class extends mock<IAgentFeedbackService>() {
			owner: URI | undefined = a;
			override readonly onDidChangeFeedback = feedback.event;
			override readonly onDidChangeFeedbackVisibility = visibility.event;
			override readonly onDidChangeFeedbackScope = scope.event;
			override getFeedbackSessionResource() { return this.owner; }
			override getFeedback(session: URI) { return items.filter(item => isEqual(item.sessionResource, session)); }
			override getVisibleResolvedFeedbackIds() { return visible; }
		};
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		store.add(new AgentFeedbackOverviewRulerContribution(editor, service, configuration));
		let changes = 0;
		store.add(model.onDidChangeDecorations(() => changes++));
		const snapshot = () => ({ changes, lines: model.getOverviewRulerDecorations().map(d => d.range.startLineNumber) });
		const change = (sessionResource: URI) => feedback.fire({ sessionResource, feedbackItems: service.getFeedback(sessionResource) });
		return { service, change, visibility, visible, scope, snapshot };
	}

	test('only changes decorations for feedback and visibility events of the owning session', () => {
		const { change, visibility, visible, snapshot } = createRuler();
		for (let i = 0; i < 200; i++) {
			change(b);
			visibility.fire(b);
		}
		const unrelated = snapshot();
		change(URI.parse('test://session/a'));
		const own = snapshot();
		visible.add('comment-2');
		visibility.fire(a);
		const shown = snapshot();
		visible.clear();
		visibility.fire(a);

		assert.deepStrictEqual({ unrelated, own, shown, hidden: snapshot() }, {
			unrelated: { changes: 0, lines: [1] },
			own: { changes: 1, lines: [1] },
			shown: { changes: 2, lines: [1, 2] },
			hidden: { changes: 3, lines: [1] },
		});
	});

	test('tracks reassignment when either owner fires an event and always refreshes on scope changes', () => {
		const { service, change, visibility, scope, snapshot } = createRuler();
		service.owner = b;
		change(URI.parse('test://session/c'));
		const unrelated = snapshot();
		change(a);
		const former = snapshot();
		change(a);
		const stale = snapshot();
		service.owner = a;
		visibility.fire(a);
		const current = snapshot();
		service.owner = undefined;
		visibility.fire(a);
		const lost = snapshot();
		service.owner = b;
		change(b);
		const gained = snapshot();
		service.owner = a;
		scope.fire();

		assert.deepStrictEqual({ unrelated, former, stale, current, lost, gained, scope: snapshot() }, {
			unrelated: { changes: 0, lines: [1] },
			former: { changes: 1, lines: [3] },
			stale: { changes: 1, lines: [3] },
			current: { changes: 2, lines: [1] },
			lost: { changes: 3, lines: [] },
			gained: { changes: 4, lines: [3] },
			scope: { changes: 5, lines: [1] },
		});
	});
});

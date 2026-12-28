/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ContentWidgetPositionPreference } from '../../../../../editor/browser/editorBrowser.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { DebugHoverWidget, findExpressionInStackFrame } from '../../browser/debugHover.js';
import type { IDebugService, IDebugSession, IExpression, IScope, IViewModel } from '../../common/debug.js';
import { Scope, StackFrame, Thread, Variable } from '../../common/debugModel.js';
import { Source } from '../../common/debugSource.js';
import { createTestSession } from './callStack.test.js';
import { createMockDebugModel, mockUriIdentityService } from './mockDebugModel.js';

suite('Debug - Hover', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('find expression in stack frame', async () => {
		const model = createMockDebugModel(disposables);
		const session = disposables.add(createTestSession(model));

		const thread = new class extends Thread {
			public override getCallStack(): StackFrame[] {
				return [stackFrame];
			}
		}(session, 'mockthread', 1);

		const firstSource = new Source({
			name: 'internalModule.js',
			path: 'a/b/c/d/internalModule.js',
			sourceReference: 10,
		}, 'aDebugSessionId', mockUriIdentityService, new NullLogService());

		const stackFrame = new class extends StackFrame {
			override getScopes(): Promise<IScope[]> {
				return Promise.resolve([scope]);
			}
		}(thread, 1, firstSource, 'app.js', 'normal', { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 10 }, 1, true);


		const scope = new class extends Scope {
			override getChildren(): Promise<IExpression[]> {
				return Promise.resolve([variableA]);
			}
		}(stackFrame, 1, 'local', 1, false, 10, 10);

		const variableA = new class extends Variable {
			override getChildren(): Promise<IExpression[]> {
				return Promise.resolve([variableB]);
			}
		}(session, 1, scope, 2, 'A', 'A', undefined, 0, 0, undefined, {}, 'string');
		const variableB = new Variable(session, 1, scope, 2, 'B', 'A.B', undefined, 0, 0, undefined, {}, 'string');

		assert.strictEqual(await findExpressionInStackFrame(stackFrame, []), undefined);
		assert.strictEqual(await findExpressionInStackFrame(stackFrame, ['A']), variableA);
		assert.strictEqual(await findExpressionInStackFrame(stackFrame, ['doesNotExist', 'no']), undefined);
		assert.strictEqual(await findExpressionInStackFrame(stackFrame, ['a']), undefined);
		assert.strictEqual(await findExpressionInStackFrame(stackFrame, ['B']), undefined);
		assert.strictEqual(await findExpressionInStackFrame(stackFrame, ['A', 'B']), variableB);
		assert.strictEqual(await findExpressionInStackFrame(stackFrame, ['A', 'C']), undefined);

		// We do not search in expensive scopes
		scope.expensive = true;
		assert.strictEqual(await findExpressionInStackFrame(stackFrame, ['A']), undefined);
	});

	test('keeps placement unlocked while loading, then resets it for another symbol', async () => {
		const visibleStore = disposables.add(new DisposableStore());
		const expression = upcastPartial<IExpression>({ hasChildren: true });
		const treeLoads: { promise: Promise<void>; resolve: () => void }[] = [];
		const widget = upcastPartial<DebugHoverWidget>({});
		Object.setPrototypeOf(widget, DebugHoverWidget.prototype);
		Object.assign(widget, {
			_isVisible: { store: visibleStore },
			showAtPosition: new Position(1, 1),
			showAtSecondaryPosition: null,
			positionPreference: [ContentWidgetPositionPreference.ABOVE, ContentWidgetPositionPreference.BELOW],
			expressionToRender: expression,
			tree: {
				setInput: () => {
					let resolve!: () => void;
					const promise = new Promise<void>(complete => resolve = complete);
					treeLoads.push({ promise, resolve });
					return promise;
				}
			},
			layoutTreeAndContainer: () => { },
			debugService: upcastPartial<IDebugService>({ getViewModel: () => upcastPartial<IViewModel>({ focusedSession: upcastPartial<IDebugSession>({}) }) }),
			editor: { hasModel: () => true, layoutContentWidget: () => { } },
			debugHoverComputer: {
				compute: async () => ({ range: new Range(1, 1, 1, 2), rangeChanged: true }),
				evaluate: async () => upcastPartial<IExpression>({ hasChildren: false })
			},
			highlightDecorations: { set: () => { }, clear: () => { } },
			domNode: document.createElement('div'),
			complexValueContainer: { hidden: false },
			valueContainer: { hidden: true },
			expressionRenderer: { renderValue: () => toDisposable(() => { }) },
			scrollbar: { scanDomNode: () => { } },
			isUpdatingTree: false
		});

		widget.beforeRender();
		widget.afterRender(ContentWidgetPositionPreference.ABOVE);
		const preferences = [widget.getPosition()?.preference];
		treeLoads[0].resolve();
		await treeLoads[0].promise;
		widget.afterRender(ContentWidgetPositionPreference.BELOW);
		preferences.push(widget.getPosition()?.preference);

		Object.assign(widget, { expressionToRender: expression });
		widget.beforeRender();
		widget.afterRender(ContentWidgetPositionPreference.ABOVE);
		preferences.push(widget.getPosition()?.preference);
		treeLoads[1].resolve();
		await treeLoads[1].promise;

		await widget.showAt(new Position(2, 1), false);
		preferences.push(widget.getPosition()?.preference);
		assert.deepStrictEqual(preferences, [
			[ContentWidgetPositionPreference.ABOVE, ContentWidgetPositionPreference.BELOW],
			[ContentWidgetPositionPreference.BELOW],
			[ContentWidgetPositionPreference.BELOW],
			[ContentWidgetPositionPreference.ABOVE, ContentWidgetPositionPreference.BELOW]
		]);

		widget.hide();
	});

	test('disposes the rendered value when showing another value and when disposed', async () => {
		const rendered: string[] = [];
		const disposed: string[] = [];
		const expressions = ['a', 'b', 'c'].map(name => upcastPartial<IExpression>({ name, hasChildren: false }));
		const widget = upcastPartial<DebugHoverWidget>({});
		Object.setPrototypeOf(widget, DebugHoverWidget.prototype);
		Object.assign(widget, {
			toDispose: [],
			debugService: upcastPartial<IDebugService>({ getViewModel: () => upcastPartial<IViewModel>({ focusedSession: upcastPartial<IDebugSession>({}) }) }),
			editor: { hasModel: () => true, layoutContentWidget: () => { } },
			debugHoverComputer: {
				compute: async () => ({ range: new Range(1, 1, 1, 2), rangeChanged: true }),
				evaluate: async () => expressions.shift()
			},
			highlightDecorations: { set: () => { }, clear: () => { } },
			domNode: document.createElement('div'),
			complexValueContainer: { hidden: false },
			valueContainer: { hidden: true },
			expressionRenderer: {
				renderValue: (_container: HTMLElement, expression: IExpression) => {
					rendered.push(expression.name);
					return toDisposable(() => disposed.push(expression.name));
				}
			},
			scrollbar: { scanDomNode: () => { } }
		});

		const states: object[] = [];
		for (let line = 1; line <= 3; line++) {
			await widget.showAt(new Position(line, 1), false);
			states.push({ rendered: rendered.slice(), disposed: disposed.slice() });
		}
		widget.dispose();
		states.push({ rendered, disposed });

		assert.deepStrictEqual(states, [
			{ rendered: ['a'], disposed: [] },
			{ rendered: ['a', 'b'], disposed: ['a'] },
			{ rendered: ['a', 'b', 'c'], disposed: ['a', 'b'] },
			{ rendered: ['a', 'b', 'c'], disposed: ['a', 'b', 'c'] }
		]);
	});
});

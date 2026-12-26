/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as dom from '../../../../../base/browser/dom.js';
import { HighlightedLabel } from '../../../../../base/browser/ui/highlightedlabel/highlightedLabel.js';
import { ITreeContextMenuEvent } from '../../../../../base/browser/ui/tree/tree.js';
import { DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService, MenuId } from '../../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { TestClipboardService } from '../../../../../platform/clipboard/test/common/testClipboardService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { IListService, WorkbenchListWidget } from '../../../../../platform/list/browser/listService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { IView, IViewDescriptor } from '../../../../common/views.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { DebugExpressionRenderer } from '../../browser/debugExpressionRenderer.js';
import { COPY_VALUE_ID, EDIT_EXPRESSION_COMMAND_ID } from '../../browser/debugCommands.js';
import { getScopesToAutoExpand, openContextMenuForVariableTreeElement, SET_VARIABLE_ID, VariablesRenderer, VariablesView } from '../../browser/variablesView.js';
import { IDebugService, IExpression, IScope, IViewModel, VARIABLES_VIEW_ID } from '../../common/debug.js';
import { canSetVariableValue } from '../../common/debugContext.js';
import { Expression, Scope, StackFrame, Thread, Variable } from '../../common/debugModel.js';
import { MockDebugService, MockSession } from '../common/mockDebug.js';

const $ = dom.$;

function assertVariable(disposables: Pick<DisposableStore, 'add'>, variablesRenderer: VariablesRenderer, displayType: boolean) {
	const session = new MockSession();
	const thread = new Thread(session, 'mockthread', 1);
	const range = {
		startLineNumber: 1,
		startColumn: 1,
		endLineNumber: undefined!,
		endColumn: undefined!
	};
	const stackFrame = new StackFrame(thread, 1, null!, 'app.js', 'normal', range, 0, true);
	const scope = new Scope(stackFrame, 1, 'local', 1, false, 10, 10);
	const node = {
		element: new Variable(session, 1, scope, 2, 'foo', 'bar.foo', undefined, 0, 0, undefined, {}, 'string'),
		depth: 0,
		visibleChildrenCount: 1,
		visibleChildIndex: -1,
		collapsible: false,
		collapsed: false,
		visible: true,
		filterData: undefined,
		children: []
	};
	const expression = $('.');
	const name = $('.');
	const type = $('.');
	const value = $('.');
	const label = disposables.add(new HighlightedLabel(name));
	const lazyButton = $('.');
	const inputBoxContainer = $('.');
	const elementDisposable = disposables.add(new DisposableStore());
	const templateDisposable = disposables.add(new DisposableStore());
	const currentElement = undefined;
	const data = {
		expression,
		name,
		type,
		value,
		label,
		lazyButton,
		inputBoxContainer,
		elementDisposable,
		templateDisposable,
		currentElement,
		typeHover: templateDisposable.add(new MutableDisposable())
	};
	variablesRenderer.renderElement(node, 0, data);
	assert.strictEqual(value.textContent, '');
	assert.strictEqual(label.element.textContent, 'foo');

	node.element.value = 'xpto';
	variablesRenderer.renderElement(node, 0, data);
	assert.strictEqual(value.textContent, 'xpto');
	assert.strictEqual(type.textContent, displayType ? 'string =' : '');
	assert.strictEqual(label.element.textContent, displayType ? 'foo: ' : 'foo =');

	variablesRenderer.disposeTemplate(data);
}

suite('Debug - Variable Debug View', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let variablesRenderer: VariablesRenderer;
	let instantiationService: TestInstantiationService;
	let expressionRenderer: DebugExpressionRenderer;
	let configurationService: TestConfigurationService;

	setup(() => {
		instantiationService = workbenchInstantiationService(undefined, disposables);
		configurationService = instantiationService.createInstance(TestConfigurationService);
		instantiationService.stub(IConfigurationService, configurationService);
		expressionRenderer = instantiationService.createInstance(DebugExpressionRenderer);
		const debugService = new MockDebugService();
		instantiationService.stub(IHoverService, NullHoverService);
		debugService.getViewModel = () => <IViewModel>{ focusedStackFrame: undefined, getSelectedExpression: () => undefined };
		debugService.getViewModel().getSelectedExpression = () => undefined;
		instantiationService.stub(IDebugService, debugService);
	});

	/**
	 * Sets up the focused stack frame and clipboard for Copy Value, and the Variables view selection when one is given.
	 * Without a selection, Copy Value is invoked for the variable that is passed to `copy`.
	 */
	function setupCopyValue(session: MockSession, selection?: (Variable | Expression)[]) {
		const clipboard = new TestClipboardService();
		instantiationService.stub(IClipboardService, clipboard);
		instantiationService.stub(IDebugService, upcastPartial<IDebugService>({
			getViewModel: () => upcastPartial<IViewModel>({ focusedStackFrame: upcastPartial<StackFrame>({ frameId: 1 }), focusedSession: session })
		}));
		if (selection) {
			instantiationService.stub(IViewsService, upcastPartial<IViewsService>({
				getFocusedView: () => upcastPartial<IViewDescriptor>({ id: VARIABLES_VIEW_ID }),
				getActiveViewWithId: <T extends IView>() => ({ treeSelection: selection }) as unknown as T
			}));
		}
		return {
			copy: (variable?: Variable | Expression) => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(COPY_VALUE_ID)!.handler(accessor, variable, variable && [variable])),
			readClipboard: () => clipboard.readText(),
		};
	}

	test('variable expressions with display type', () => {
		configurationService.setUserConfiguration('debug.showVariableTypes', true);
		instantiationService.stub(IConfigurationService, configurationService);
		variablesRenderer = instantiationService.createInstance(VariablesRenderer, expressionRenderer);
		assertVariable(disposables, variablesRenderer, true);
	});

	test('variable expressions', () => {
		configurationService.setUserConfiguration('debug.showVariableTypes', false);
		instantiationService.stub(IConfigurationService, configurationService);
		variablesRenderer = instantiationService.createInstance(VariablesRenderer, expressionRenderer);
		assertVariable(disposables, variablesRenderer, false);
	});

	test('canSetVariableValue matches the Set Value menu enablement', () => {
		const session = new MockSession();
		const stackFrame = new StackFrame(new Thread(session, 'mockthread', 1), 1, null!, 'app.js', 'normal', { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, 0, true);
		const scope = new Scope(stackFrame, 1, 'local', 1, false, 10, 10);
		const variable = (evaluateName: string | undefined, presentationHint?: DebugProtocol.VariablePresentationHint) => new Variable(session, 1, scope, 0, 'foo', evaluateName, '1', 0, 0, undefined, presentationHint);
		const evaluate = () => [variable('foo'), variable(undefined), variable('foo', { attributes: ['readOnly'] }), variable('foo', { lazy: true })].map(canSetVariableValue);

		session.capabilities = { supportsSetExpression: true };
		const setExpression = evaluate();
		session.capabilities = { supportsSetVariable: true };
		assert.deepStrictEqual({ setExpression, setVariable: evaluate() }, {
			setExpression: [true, false, false, false],
			setVariable: [true, true, false, false],
		});
	});

	test('Set Value command uses the focused variable or the context menu target', async () => {
		const session = new MockSession();
		session.capabilities = { supportsSetVariable: true };
		const parent = new Expression('watch');
		const contextTarget = new Variable(session, 1, parent, 2, 'a', 'watch.a', '1', 0, 0, undefined, undefined);
		const focusedVariable = new Variable(session, 1, parent, 3, 'b', 'watch.b', '2', 0, 0, undefined, undefined);
		const selected: { expression: IExpression | undefined; settingWatch: boolean }[] = [];
		const viewModel = upcastPartial<IViewModel>({
			focusedSession: session,
			setSelectedExpression: (expression, settingWatch) => selected.push({ expression, settingWatch })
		});
		const debugService = upcastPartial<IDebugService>({ getViewModel: () => viewModel });
		const view = Object.assign(upcastPartial<VariablesView>({ setValue: VariablesView.prototype.setValue }), {
			tree: { getFocus: () => [focusedVariable] },
			debugService
		});
		Object.setPrototypeOf(view, VariablesView.prototype);
		instantiationService.stub(IViewsService, upcastPartial<IViewsService>({
			getActiveViewWithId: <T extends IView>() => view as T
		}));
		const command = CommandsRegistry.getCommand(SET_VARIABLE_ID)!;
		const contextKeyService: IContextKeyService = upcastPartial<IContextKeyService>({ createOverlay: () => contextKeyService });
		await openContextMenuForVariableTreeElement(
			contextKeyService,
			upcastPartial<IMenuService>({ getMenuActions: () => [] }),
			upcastPartial<IContextMenuService>({ showContextMenu: () => { } }),
			MenuId.DebugVariablesContext,
			upcastPartial<ITreeContextMenuEvent<IExpression | IScope>>({ element: contextTarget, anchor: document.body })
		);

		await instantiationService.invokeFunction(accessor => command.handler(accessor));
		await instantiationService.invokeFunction(accessor => command.handler(accessor, {
			sessionId: session.getId(),
			container: { expression: parent.name },
			variable: contextTarget.toDebugProtocolObject()
		}));

		assert.deepStrictEqual(selected, [
			{ expression: focusedVariable, settingWatch: false },
			{ expression: contextTarget, settingWatch: false }
		]);
	});

	test('Watch F2 sets the focused child variable', () => {
		const session = new MockSession();
		session.capabilities = { supportsSetVariable: true };
		const parent = new Expression('watch');
		const child = new Variable(session, 1, parent, 2, 'child', 'watch.child', '1', 0, 0, undefined, undefined);
		const selected: { expression: IExpression | undefined; settingWatch: boolean }[] = [];
		const viewModel = upcastPartial<IViewModel>({
			focusedSession: session,
			setSelectedExpression: (expression, settingWatch) => selected.push({ expression, settingWatch })
		});
		instantiationService.stub(IDebugService, upcastPartial<IDebugService>({ getViewModel: () => viewModel }));
		instantiationService.stub(IListService, upcastPartial<IListService>({
			lastFocusedList: upcastPartial<WorkbenchListWidget>({ getFocus: () => [child] })
		}));

		const command = CommandsRegistry.getCommand(EDIT_EXPRESSION_COMMAND_ID)!;
		instantiationService.invokeFunction(accessor => command.handler(accessor));

		assert.deepStrictEqual(selected, [{ expression: child, settingWatch: true }]);
	});

	test('Copy Value with multiple selected variables uses the displayed value only for an unexpanded aggregate placeholder', async () => {
		const session = new MockSession();
		const parent = new Expression('watch');
		const variable = (name: string, displayedValue: string) => new Variable(session, 1, parent, 0, name, name, displayedValue, 0, 0, undefined, undefined);
		const selection = [
			variable('noResponse', 'displayed-no-response'),
			variable('placeholderWithReference', 'displayed-placeholder'),
			variable('ordinaryText', 'displayed-ordinary'),
			variable('placeholderWithoutReference', 'displayed-scalar'),
		];
		const responses: Record<string, DebugProtocol.EvaluateResponse | undefined> = {
			noResponse: undefined,
			placeholderWithReference: { body: { result: '{...}', variablesReference: 7 } } as DebugProtocol.EvaluateResponse,
			ordinaryText: { body: { result: 'ordinary text', variablesReference: 8 } } as DebugProtocol.EvaluateResponse,
			placeholderWithoutReference: { body: { result: '{...}', variablesReference: 0 } } as DebugProtocol.EvaluateResponse,
		};
		session.evaluate = async expression => responses[expression]!;
		const { copy, readClipboard } = setupCopyValue(session, selection);

		const copied = copy();
		selection[1].value = 'updated-placeholder';
		await copied;

		assert.strictEqual(await readClipboard(), ['displayed-placeholder', 'ordinary text', '{...}'].join('\n'));
	});

	test('Copy Value strips ANSI codes from the displayed fallback and keeps the placeholder when the displayed value is empty or an error', async () => {
		const session = Object.assign(new MockSession(), { rememberedCapabilities: { supportsANSIStyling: true } });
		const parent = new Expression('watch');
		const variable = (name: string, displayedValue: string, available = true) => new Variable(session, 1, parent, 0, name, name, displayedValue, 0, 0, undefined, undefined, undefined, undefined, available);
		const lazyFailed = variable('lazyFailed', 'lazy expansion error');
		lazyFailed.lazyEvaluationFailed = true;
		const selection = [
			variable('colored', '\x1b[31mred\x1b[0m'),
			variable('empty', ''),
			variable('onlyAnsi', '\x1b[0m'),
			variable('unavailable', 'child fetch error', false),
			lazyFailed,
		];
		session.evaluate = async () => ({ body: { result: '{...}', variablesReference: 7 } }) as DebugProtocol.EvaluateResponse;
		const { copy, readClipboard } = setupCopyValue(session, selection);

		await copy();

		assert.strictEqual(await readClipboard(), ['red', '{...}', '{...}', '{...}', '{...}'].join('\n'));
	});

	for (const [title, evaluateSibling] of [
		['a rejecting evaluation', async () => { throw new Error('evaluation failed'); }],
		['a reply without a body', async () => upcastPartial<DebugProtocol.EvaluateResponse>({})],
	] as const) {
		test(`Copy Value copies the displayed selection when the evaluation has ${title}`, async () => {
			const session = new MockSession();
			const parent = new Expression('watch');
			const variable = (name: string, displayedValue: string) => new Variable(session, 1, parent, 0, name, name, displayedValue, 0, 0, undefined, undefined);
			const selection = [variable('ok', 'displayed-ok'), variable('failing', 'displayed-failing')];
			session.evaluate = async expression => expression === 'failing'
				? evaluateSibling()
				: upcastPartial<DebugProtocol.EvaluateResponse>({ body: { result: 'adapter-result', variablesReference: 0 } });
			const { copy, readClipboard } = setupCopyValue(session, selection);

			const copied = copy();
			selection[0].value = 'later-frame-ok';
			selection[1].value = 'later-frame-failing';
			await copied;

			assert.strictEqual(await readClipboard(), ['displayed-ok', 'displayed-failing'].join('\n'));
		});
	}

	test('Copy Value from the variable tooltip uses the displayed aggregate without fetching children', async () => {
		const session = new MockSession();
		let childRequests = 0;
		session.variables = async () => {
			childRequests++;
			return upcastPartial<DebugProtocol.VariablesResponse>({ body: { variables: [] } });
		};
		session.evaluate = async () => upcastPartial<DebugProtocol.EvaluateResponse>({ body: { result: '{...}', variablesReference: 7 } });
		const variable = new Variable(session, 1, new Expression('registers'), 7, 'flags', 'flags', '{zero: 1}', 1, 0, undefined, undefined);
		const { copy, readClipboard } = setupCopyValue(session);

		await copy(variable);

		assert.deepStrictEqual({ clipboardText: await readClipboard(), childRequests }, { clipboardText: '{zero: 1}', childRequests: 0 });
	});

	test('auto-expands non-expensive scopes among the first three', () => {
		const session = new MockSession();
		const thread = new Thread(session, 'mockthread', 1);
		const range = {
			startLineNumber: 1,
			startColumn: 1,
			endLineNumber: 1,
			endColumn: 1
		};
		const frame = new StackFrame(thread, 1, null!, 'app.js', 'normal', range, 0, true);
		const scopes = [
			new Scope(frame, 1, 'Local', 1, false),
			new Scope(frame, 2, 'Closure', 2, false),
			new Scope(frame, 3, 'Global', 3, true),
			new Scope(frame, 4, 'Module', 4, false)
		];

		assert.deepStrictEqual(getScopesToAutoExpand(scopes), [scopes[0], scopes[1]]);
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, debouncedObservable, derived, IObservable, ISettableObservable, ObservablePromise, observableValue } from '../../../../base/common/observable.js';
import { basename } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Range } from '../../../../editor/common/core/range.js';
import { localize } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IChatWidget, IChatWidgetService } from '../../chat/browser/chat.js';
import { ChatContextPick, IChatContextPicker, IChatContextPickerItem, IChatContextPickService } from '../../chat/browser/attachments/chatContextPickService.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { formatDebugSessionSnapshot, IChatRequestFileEntry, IChatRequestVariableEntry, IDebugSessionBreakpointEntry, IDebugSessionCallStackFrameEntry, IDebugSessionScopeSummary, IDebugSessionVariableEntry, IDebugSessionVariableSummary, IDebugSessionWatchSummary, IDebugVariableEntry } from '../../chat/common/attachments/chatVariableEntries.js';
import { CONTEXT_CALLSTACK_ITEM_TYPE, getStateLabel, IDebugService, IDebugSession, IExpression, IReplElement, IScope, IStackFrame, State } from '../common/debug.js';
import { Variable } from '../common/debugModel.js';
import { ReplGroup, ReplOutputElement, ReplVariableElement } from '../common/replModel.js';

const MAX_DEBUG_SESSION_CALL_STACK_FRAMES = 25;
const MAX_DEBUG_SESSION_THREADS = 5;
const MAX_DEBUG_SESSION_BREAKPOINTS = 50;
const MAX_DEBUG_SESSION_WATCHES = 25;
const MAX_DEBUG_SESSION_SCOPES = 10;
const MAX_DEBUG_SESSION_VARIABLES_PER_SCOPE = 50;
const MAX_DEBUG_SESSION_CONSOLE_CHARS = 200_000;

const enum PickerMode {
	Main = 'main',
	Expression = 'expression',
}

export class DebugSessionContextPick implements IChatContextPickerItem {
	readonly type = 'pickerPick';
	readonly label = localize('chatContext.debugSession', 'Debug Session...');
	readonly icon = Codicon.debug;
	readonly ordinal = -200;

	constructor(
		@IDebugService private readonly debugService: IDebugService,
	) { }

	isEnabled(): boolean {
		return this.debugService.getModel().getSessions(false).length > 0;
	}

	asPicker(_widget: IChatWidget): IChatContextPicker {
		const store = new DisposableStore();
		const mode: ISettableObservable<PickerMode> = observableValue('debugPicker.mode', PickerMode.Main);
		const query: ISettableObservable<string> = observableValue('debugPicker.query', '');

		const picksObservable = this.createPicksObservable(mode, query, store);

		return {
			placeholder: localize('selectDebugData', 'Select debug data to attach'),
			picks: (_queryObs: IObservable<string>, token: CancellationToken) => {
				// Connect the external query observable to our internal one
				store.add(autorun(reader => {
					query.set(_queryObs.read(reader), undefined);
				}));

				const cts = new CancellationTokenSource(token);
				store.add(toDisposable(() => cts.dispose(true)));

				return picksObservable;
			},
			goBack: () => {
				if (mode.get() === PickerMode.Expression) {
					mode.set(PickerMode.Main, undefined);
					return true; // Stay in picker
				}
				return false; // Go back to main context menu
			},
			dispose: () => store.dispose(),
		};
	}

	private createPicksObservable(
		mode: ISettableObservable<PickerMode>,
		query: IObservable<string>,
		store: DisposableStore
	): IObservable<{ busy: boolean; picks: ChatContextPick[] }> {
		const debouncedQuery = debouncedObservable(query, 300);

		return derived(reader => {
			const currentMode = mode.read(reader);

			if (currentMode === PickerMode.Expression) {
				return this.getExpressionPicks(debouncedQuery, store);
			} else {
				return this.getMainPicks(mode);
			}
		}).flatten();
	}

	private getMainPicks(mode: ISettableObservable<PickerMode>): IObservable<{ busy: boolean; picks: ChatContextPick[] }> {
		// Return an observable that resolves to the main picks
		const promise = derived(_reader => {
			return new ObservablePromise(this.buildMainPicks(mode));
		});

		return promise.map((value, reader) => {
			const result = value.promiseResult.read(reader);
			return { picks: result?.data || [], busy: result === undefined };
		});
	}

	private async buildMainPicks(mode: ISettableObservable<PickerMode>): Promise<ChatContextPick[]> {
		const picks: ChatContextPick[] = [];
		const model = this.debugService.getModel();
		const viewModel = this.debugService.getViewModel();
		const stackFrame = viewModel.focusedStackFrame;
		const focusedSession = viewModel.focusedSession;

		const sessions = getAttachableDebugSessions(model.getSessions(false));
		if (sessions.length > 0) {
			picks.push({ type: 'separator', label: localize('debugSessions', 'Debug Sessions') });
			for (const session of sessions) {
				picks.push({
					label: session.getLabel(),
					description: formatDebugSessionDescription(session),
					iconClass: ThemeIcon.asClassName(Codicon.debug),
					asAttachment: (): Promise<IChatRequestVariableEntry> => createDebugSessionEntry(session, this.debugService),
				});
			}
		}

		if (!focusedSession || focusedSession.state !== State.Stopped || !stackFrame) {
			return picks;
		}

		picks.push({ type: 'separator', label: localize('pausedDebugContext', 'Paused Frame Context') });

		// Add "Expression Value..." option
		picks.push({
			label: localize('expressionValue', 'Expression Value...'),
			iconClass: ThemeIcon.asClassName(Codicon.symbolVariable),
			asAttachment: () => {
				// Switch to expression mode
				mode.set(PickerMode.Expression, undefined);
				return 'noop';
			},
		});

		// Add watch expressions section
		const watches = model.getWatchExpressions();
		if (watches.length > 0) {
			picks.push({ type: 'separator', label: localize('watchExpressions', 'Watch Expressions') });
			for (const watch of watches) {
				picks.push({
					label: watch.name,
					description: watch.value,
					iconClass: ThemeIcon.asClassName(Codicon.eye),
					asAttachment: (): IChatRequestVariableEntry[] => createDebugAttachments(stackFrame, createDebugVariableEntry(watch)),
				});
			}
		}

		// Add scopes and their variables
		let scopes: IScope[] = [];
		try {
			scopes = await stackFrame.getScopes();
		} catch {
			// Ignore errors when fetching scopes
		}

		for (const scope of scopes) {
			// Include variables from non-expensive scopes
			if (scope.expensive && !scope.childrenHaveBeenLoaded) {
				continue;
			}

			picks.push({ type: 'separator', label: scope.name });
			try {
				const variables = await scope.getChildren();
				if (variables.length > 1) {
					picks.push({
						label: localize('allVariablesInScope', 'All variables in {0}', scope.name),
						iconClass: ThemeIcon.asClassName(Codicon.symbolNamespace),
						asAttachment: (): IChatRequestVariableEntry[] => createDebugAttachments(stackFrame, createScopeEntry(scope, variables)),
					});
				}
				for (const variable of variables) {
					picks.push({
						label: variable.name,
						description: formatVariableDescription(variable),
						iconClass: ThemeIcon.asClassName(Codicon.symbolVariable),
						asAttachment: (): IChatRequestVariableEntry[] => createDebugAttachments(stackFrame, createDebugVariableEntry(variable)),
					});
				}
			} catch {
				// Ignore errors when fetching variables
			}
		}

		return picks;
	}

	private getExpressionPicks(
		query: IObservable<string>,
		_store: DisposableStore
	): IObservable<{ busy: boolean; picks: ChatContextPick[] }> {
		const promise = derived((reader) => {
			const queryValue = query.read(reader);
			const cts = new CancellationTokenSource();
			reader.store.add(toDisposable(() => cts.dispose(true)));
			return new ObservablePromise(this.evaluateExpression(queryValue, cts.token));
		});

		return promise.map((value, r) => {
			const result = value.promiseResult.read(r);
			return { picks: result?.data || [], busy: result === undefined };
		});
	}

	private async evaluateExpression(expression: string, token: CancellationToken): Promise<ChatContextPick[]> {
		if (!expression.trim()) {
			return [{
				label: localize('typeExpression', 'Type an expression to evaluate...'),
				disabled: true,
				asAttachment: () => 'noop',
			}];
		}

		const viewModel = this.debugService.getViewModel();
		const session = viewModel.focusedSession;
		const stackFrame = viewModel.focusedStackFrame;

		if (!session || !stackFrame) {
			return [{
				label: localize('noDebugSession', 'No active debug session'),
				disabled: true,
				asAttachment: () => 'noop',
			}];
		}

		try {
			const response = await session.evaluate(expression, stackFrame.frameId, 'watch');

			if (token.isCancellationRequested) {
				return [];
			}

			if (response?.body) {
				const resultValue = response.body.result;
				const resultType = response.body.type;
				return [{
					label: expression,
					description: formatExpressionResult(resultValue, resultType),
					iconClass: ThemeIcon.asClassName(Codicon.symbolVariable),
					asAttachment: (): IChatRequestVariableEntry[] => createDebugAttachments(stackFrame, {
						kind: 'debugVariable',
						id: `debug-expression:${expression}`,
						name: expression,
						fullName: expression,
						icon: Codicon.debug,
						value: resultValue,
						expression: expression,
						type: resultType,
						modelDescription: formatModelDescription(expression, resultValue, resultType),
					}),
				}];
			} else {
				return [{
					label: expression,
					description: localize('noResult', 'No result'),
					disabled: true,
					asAttachment: () => 'noop',
				}];
			}
		} catch (err) {
			return [{
				label: expression,
				description: err instanceof Error ? err.message : localize('evaluationError', 'Evaluation error'),
				disabled: true,
				asAttachment: () => 'noop',
			}];
		}
	}
}

function createDebugVariableEntry(expression: IExpression): IDebugVariableEntry {
	return {
		kind: 'debugVariable',
		id: `debug-variable:${expression.getId()}`,
		name: expression.name,
		fullName: expression.name,
		icon: Codicon.debug,
		value: expression.value,
		expression: expression.name,
		type: expression.type,
		modelDescription: formatModelDescription(expression.name, expression.value, expression.type),
	};
}

/**
 * Creates the chat attachment for the location the debugger is paused at.
 */
export function createPausedLocationEntry(stackFrame: IStackFrame): IChatRequestFileEntry {
	const uri = stackFrame.source.uri;
	if (stackFrame.range.startLineNumber < 1) {
		// Debug adapters report line 0 when they don't know where the frame is paused.
		// Attach the file without a range so the model isn't pointed at the wrong line.
		const frameDescription = stackFrame.name ? ` in "${stackFrame.name}"` : '';
		return {
			kind: 'file',
			value: uri,
			id: `debug-paused-location:${uri.toString()}`,
			name: basename(uri),
			modelDescription: `The debugger is currently paused somewhere in this file${frameDescription}. The debug adapter did not report the line it is paused on.`,
		};
	}

	let range = Range.lift(stackFrame.range);
	if (range.startColumn < 1) {
		// Debug adapters report column 0 when they don't know it. Attach the whole line
		// instead, since chat participants can't handle a range with a zero position.
		range = new Range(range.startLineNumber, 1, range.startLineNumber + 1, 1);
	} else if (range.isEmpty()) {
		range = range.setEndPosition(range.startLineNumber + 1, 1);
	}

	return {
		kind: 'file',
		value: { uri, range },
		id: `debug-paused-location:${uri.toString()}:${range.startLineNumber}`,
		name: basename(uri),
		modelDescription: 'The debugger is currently paused at this location',
	};
}

function createDebugAttachments(stackFrame: IStackFrame, variableEntry: IDebugVariableEntry): IChatRequestVariableEntry[] {
	return [
		createPausedLocationEntry(stackFrame),
		variableEntry,
	];
}

function createScopeEntry(scope: IScope, variables: IExpression[]): IDebugVariableEntry {
	const variablesSummary = variables.map(v => `${v.name}: ${v.value}`).join('\n');
	return {
		kind: 'debugVariable',
		id: `debug-scope:${scope.name}`,
		name: `Scope: ${scope.name}`,
		fullName: `Scope: ${scope.name}`,
		icon: Codicon.debug,
		value: variablesSummary,
		expression: scope.name,
		type: 'scope',
		modelDescription: `Debug scope "${scope.name}" with ${variables.length} variables:\n${variablesSummary}`,
	};
}

function formatVariableDescription(expression: IExpression): string {
	const value = expression.value;
	const type = expression.type;
	if (type && value) {
		return `${type}: ${value}`;
	}
	return value || type || '';
}

function formatExpressionResult(value: string, type?: string): string {
	if (type && value) {
		return `${type}: ${value}`;
	}
	return value || type || '';
}

function formatModelDescription(name: string, value: string, type?: string): string {
	let description = `Debug variable "${name}"`;
	if (type) {
		description += ` of type ${type}`;
	}
	description += ` with value: ${value}`;
	return description;
}

function getAttachableDebugSessions(sessions: readonly IDebugSession[]): IDebugSession[] {
	const headerSessions = new Set<IDebugSession>();
	for (const session of sessions) {
		if (session.compact && session.parentSession) {
			headerSessions.add(session.parentSession);
		}
	}
	return sessions.filter(session => !headerSessions.has(session));
}

function formatDebugSessionDescription(session: IDebugSession): string {
	const stateLabel = session.state === State.Stopped
		? localize('debugSessionState.paused', 'Paused')
		: session.state === State.Running
			? localize('debugSessionState.running', 'Running')
			: session.state === State.Initializing
				? localize('debugSessionState.initializing', 'Initializing')
				: localize('debugSessionState.inactive', 'Inactive');
	const type = session.configuration.type;
	return type ? `${stateLabel} \u00B7 ${type}` : stateLabel;
}

function collectConsoleOutput(session: IDebugSession): string | undefined {
	const elements: IReplElement[] = [];
	const pending = [...session.getReplElements()].reverse();
	while (pending.length > 0) {
		const element = pending.pop();
		if (!element) {
			continue;
		}
		if (element instanceof ReplGroup) {
			const children = element.getChildren();
			for (let i = children.length - 1; i >= 0; i--) {
				pending.push(children[i]);
			}
		} else if (element instanceof ReplOutputElement || element instanceof ReplVariableElement) {
			elements.push(element);
		}
	}
	if (elements.length === 0) {
		return undefined;
	}
	const chunks: string[] = [];
	let totalChars = 0;
	for (let i = elements.length - 1; i >= 0; i--) {
		const element = elements[i];
		const text = (element instanceof ReplOutputElement
			? `${element.value.trimEnd()}${element.sourceData ? ` ${element.sourceData.source.name}` : ''}${element.count > 1 ? ` (repeated ${element.count} times)` : ''}`
			: element.toString()).trimEnd();
		if (!text) {
			continue;
		}
		const remaining = MAX_DEBUG_SESSION_CONSOLE_CHARS - totalChars;
		if (remaining <= 0) {
			break;
		}
		if (text.length > remaining) {
			chunks.push(text.slice(text.length - remaining));
			totalChars = MAX_DEBUG_SESSION_CONSOLE_CHARS;
			break;
		}
		chunks.push(text);
		totalChars += text.length + 1;
	}
	if (chunks.length === 0) {
		return undefined;
	}
	chunks.reverse();
	return chunks.join('\n');
}

/**
 * Captures an attach-time snapshot of a debug session as a chat variable entry.
 */
export async function createDebugSessionEntry(session: IDebugSession, debugService: IDebugService): Promise<IDebugSessionVariableEntry> {
	const viewModel = debugService.getViewModel();
	const model = debugService.getModel();

	const sessionName = session.getLabel();
	const sessionType = session.configuration.type || 'debug';
	const sessionState = getStateLabel(session.state);
	const requestType = session.configuration.request || undefined;

	const rawStopped = session.getStoppedDetails();
	const stoppedDetails = rawStopped && (rawStopped.reason || rawStopped.description || rawStopped.text)
		? {
			...(rawStopped.reason ? { reason: rawStopped.reason } : {}),
			...(rawStopped.description ? { description: rawStopped.description } : {}),
			...(rawStopped.text ? { text: rawStopped.text } : {}),
		}
		: undefined;

	// Prioritize the focused thread (if it belongs to this session) and stopped threads.
	const focusedThreadId = viewModel.focusedThread?.session.getId() === session.getId()
		? viewModel.focusedThread.threadId
		: undefined;
	const threads = [...session.getAllThreads()].sort((a, b) => {
		if (a.threadId === focusedThreadId) {
			return -1;
		}
		if (b.threadId === focusedThreadId) {
			return 1;
		}
		if (a.stopped !== b.stopped) {
			return a.stopped ? -1 : 1;
		}
		return 0;
	});

	const callStack: IDebugSessionCallStackFrameEntry[] = [];
	for (const thread of threads.slice(0, MAX_DEBUG_SESSION_THREADS)) {
		if (callStack.length >= MAX_DEBUG_SESSION_CALL_STACK_FRAMES) {
			break;
		}
		for (const frame of thread.getCallStack()) {
			if (callStack.length >= MAX_DEBUG_SESSION_CALL_STACK_FRAMES) {
				break;
			}
			callStack.push({
				threadName: thread.name,
				frameName: frame.name,
				...(frame.source.inMemory ? {} : { uri: frame.source.uri }),
				...(frame.source.name ? { sourceName: frame.source.name } : {}),
				...(frame.range.startLineNumber > 0 ? { line: frame.range.startLineNumber } : {}),
				...(frame.range.startColumn > 0 ? { column: frame.range.startColumn } : {}),
			});
		}
	}

	const breakpoints: IDebugSessionBreakpointEntry[] = model.getBreakpoints()
		.slice(0, MAX_DEBUG_SESSION_BREAKPOINTS)
		.map(bp => ({
			uri: bp.uri,
			line: bp.lineNumber,
			enabled: bp.enabled,
			...(bp.condition ? { condition: bp.condition } : {}),
			...(bp.hitCondition ? { hitCondition: bp.hitCondition } : {}),
			...(bp.logMessage ? { logMessage: bp.logMessage } : {}),
		}));

	const watches: IDebugSessionWatchSummary[] = model.getWatchExpressions()
		.slice(0, MAX_DEBUG_SESSION_WATCHES)
		.map(watch => ({
			name: watch.name,
		}));

	// Collect non-expensive scopes from the focused frame (or top frame of a stopped thread) when paused.
	const targetFrame = viewModel.focusedStackFrame?.thread.session.getId() === session.getId()
		? viewModel.focusedStackFrame
		: threads.find(t => t.stopped)?.getTopStackFrame();

	const scopes: IDebugSessionScopeSummary[] = [];
	if (session.state === State.Stopped && targetFrame) {
		try {
			const frameScopes = await targetFrame.getScopes();
			for (const scope of frameScopes.slice(0, MAX_DEBUG_SESSION_SCOPES)) {
				if (scope.expensive && !scope.childrenHaveBeenLoaded) {
					continue;
				}
				try {
					const children = await scope.getChildren();
					const variables: IDebugSessionVariableSummary[] = children
						.slice(0, MAX_DEBUG_SESSION_VARIABLES_PER_SCOPE)
						.map(v => ({
							name: v.name,
							value: v.value,
							...(v.type ? { type: v.type } : {}),
						}));
					if (variables.length > 0) {
						scopes.push({ name: scope.name, variables });
					}
				} catch {
					// Ignore errors when fetching variables for a scope
				}
			}
		} catch {
			// Ignore errors when fetching scopes
		}
	}

	const consoleOutput = collectConsoleOutput(session);

	const baseEntry = {
		debugSessionId: session.getId(),
		sessionName,
		sessionType,
		sessionState,
		...(requestType ? { requestType } : {}),
		...(stoppedDetails ? { stoppedDetails } : {}),
		...(callStack.length > 0 ? { callStack } : {}),
		...(breakpoints.length > 0 ? { breakpoints } : {}),
		...(watches.length > 0 ? { watches } : {}),
		...(scopes.length > 0 ? { scopes } : {}),
		...(consoleOutput ? { consoleOutput } : {}),
	};

	const summary = formatDebugSessionSnapshot(baseEntry);

	return {
		kind: 'debugSession',
		id: `debug-session:${session.getId()}`,
		name: sessionName,
		fullName: sessionName,
		icon: Codicon.debug,
		...baseEntry,
		value: summary,
		modelDescription: summary,
	};
}

function resolveSessionFromCallStackContext(debugService: IDebugService, args: unknown[]): IDebugSession | undefined {
	for (const arg of args) {
		if (typeof arg === 'string') {
			const session = debugService.getModel().getSession(arg, true);
			if (session) {
				return session;
			}
		} else if (typeof arg === 'object' && arg !== null) {
			const sessionId = (arg as { sessionId?: unknown }).sessionId;
			if (typeof sessionId === 'string') {
				const session = debugService.getModel().getSession(sessionId, true);
				if (session) {
					return session;
				}
			}
		}
	}
	return debugService.getViewModel().focusedSession;
}

export class DebugChatContextContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.chat.debugChatContextContribution';

	constructor(
		@IChatContextPickService contextPickService: IChatContextPickService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(contextPickService.registerChatContextItem(instantiationService.createInstance(DebugSessionContextPick)));
	}
}

// Context menu action: Add debug session to chat from Call Stack view
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.debug.action.addDebugSessionToChat',
			title: localize('addToChat', 'Add to Chat'),
			f1: false,
			menu: {
				id: MenuId.DebugCallStackContext,
				group: 'z_commands',
				order: 110,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, CONTEXT_CALLSTACK_ITEM_TYPE.isEqualTo('session'))
			}
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const chatWidgetService = accessor.get(IChatWidgetService);
		const debugService = accessor.get(IDebugService);
		const session = resolveSessionFromCallStackContext(debugService, args);
		if (!session) {
			return;
		}
		const widget = await chatWidgetService.revealWidget();
		if (!widget) {
			return;
		}
		const entry = await createDebugSessionEntry(session, debugService);
		widget.attachmentModel.addContext(entry);
	}
});

// Context menu action: Add variable to chat
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.debug.action.addVariableToChat',
			title: localize('addToChat', 'Add to Chat'),
			f1: false,
			menu: {
				id: MenuId.DebugVariablesContext,
				group: 'z_commands',
				order: 110,
				when: ChatContextKeys.enabled
			}
		});
	}

	override async run(accessor: ServicesAccessor, context: unknown): Promise<void> {
		const chatWidgetService = accessor.get(IChatWidgetService);
		const debugService = accessor.get(IDebugService);
		const widget = await chatWidgetService.revealWidget();
		if (!widget) {
			return;
		}

		// Context is the variable from the variables view
		const entry = createDebugVariableEntryFromContext(context);
		if (entry) {
			const stackFrame = debugService.getViewModel().focusedStackFrame;
			if (stackFrame) {
				widget.attachmentModel.addContext(createPausedLocationEntry(stackFrame));
			}
			widget.attachmentModel.addContext(entry);
		}
	}
});

// Context menu action: Add watch expression to chat
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.debug.action.addWatchExpressionToChat',
			title: localize('addToChat', 'Add to Chat'),
			f1: false,
			menu: {
				id: MenuId.DebugWatchContext,
				group: 'z_commands',
				order: 110,
				when: ChatContextKeys.enabled
			}
		});
	}

	override async run(accessor: ServicesAccessor, context: IExpression): Promise<void> {
		const chatWidgetService = accessor.get(IChatWidgetService);
		const debugService = accessor.get(IDebugService);
		const widget = await chatWidgetService.revealWidget();
		if (!context || !widget) {
			return;
		}

		// Context is the expression (watch expression or variable under it)
		const stackFrame = debugService.getViewModel().focusedStackFrame;
		if (stackFrame) {
			widget.attachmentModel.addContext(createPausedLocationEntry(stackFrame));
		}
		widget.attachmentModel.addContext(createDebugVariableEntry(context));
	}
});

// Context menu action: Add scope to chat
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.debug.action.addScopeToChat',
			title: localize('addToChat', 'Add to Chat'),
			f1: false,
			menu: {
				id: MenuId.DebugScopesContext,
				group: 'z_commands',
				order: 1,
				when: ChatContextKeys.enabled
			}
		});
	}

	override async run(accessor: ServicesAccessor, context: IScopesContext): Promise<void> {
		const chatWidgetService = accessor.get(IChatWidgetService);
		const debugService = accessor.get(IDebugService);
		const widget = await chatWidgetService.revealWidget();
		if (!context || !widget) {
			return;
		}

		// Get the actual scope and its variables
		const viewModel = debugService.getViewModel();
		const stackFrame = viewModel.focusedStackFrame;
		if (!stackFrame) {
			return;
		}

		try {
			const scopes = await stackFrame.getScopes();
			const scope = scopes.find(s => s.name === context.scope.name);
			if (scope) {
				const variables = await scope.getChildren();
				widget.attachmentModel.addContext(createPausedLocationEntry(stackFrame));
				widget.attachmentModel.addContext(createScopeEntry(scope, variables));
			}
		} catch {
			// Ignore errors
		}
	}
});

interface IScopesContext {
	scope: { name: string };
}

interface IVariablesContext {
	sessionId: string | undefined;
	variable: { name: string; value: string; type?: string; evaluateName?: string };
}

function isVariablesContext(context: unknown): context is IVariablesContext {
	return typeof context === 'object' && context !== null && 'variable' in context && 'sessionId' in context;
}

function createDebugVariableEntryFromContext(context: unknown): IDebugVariableEntry | undefined {
	// The context can be either a Variable directly, or an IVariablesContext object
	if (context instanceof Variable) {
		return createDebugVariableEntry(context);
	}

	// Handle IVariablesContext format from the variables view
	if (isVariablesContext(context)) {
		const variable = context.variable;
		return {
			kind: 'debugVariable',
			id: `debug-variable:${variable.name}`,
			name: variable.name,
			fullName: variable.evaluateName ?? variable.name,
			icon: Codicon.debug,
			value: variable.value,
			expression: variable.evaluateName ?? variable.name,
			type: variable.type,
			modelDescription: formatModelDescription(variable.evaluateName || variable.name, variable.value, variable.type),
		};
	}

	return undefined;
}

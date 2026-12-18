/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { decodeKeybinding } from '../../../../../../base/common/keybindings.js';
import { KeyCode, KeyMod } from '../../../../../../base/common/keyCodes.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { revive } from '../../../../../../base/common/marshalling.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { OperatingSystem } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { pasteWidgetVisibleCtx } from '../../../../../../editor/contrib/dropOrPasteInto/browser/copyPasteController.js';
import { dropWidgetVisibleCtx } from '../../../../../../editor/contrib/dropOrPasteInto/browser/dropIntoEditorController.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { Action2, MenuId, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { ContextKeyValue } from '../../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { KeybindingResolver, ResultKind } from '../../../../../../platform/keybinding/common/keybindingResolver.js';
import { KeybindingsRegistry } from '../../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ResolvedKeybindingItem } from '../../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IsSessionsWindowContext } from '../../../../../common/contextkeys.js';
import { AGENT_HOST_EXISTING_SESSION_HARNESS_PICKER_ENABLED_CONTEXT_KEY } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { type IChatAcceptInputOptions, IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { CancelAction, ChatEditingSessionSubmitAction, ChatSessionPrimaryPickerAction, ChatSubmitAction, createChatInputToolbarContext, ExecuteHandoffActionId, GetHandoffsActionId, OpenDelegationPickerAction, OpenModelPickerAction, OpenModePickerAction, OpenSessionTargetPickerAction, registerChatExecuteActions } from '../../../browser/actions/chatExecuteActions.js';
import { ConfigureToolsAction } from '../../../browser/actions/chatToolActions.js';
import { ChatQueueMessageAction, ChatSteerWithMessageAction } from '../../../browser/actions/chatQueueActions.js';
import { AgentSessionProviders } from '../../../browser/agentSessions/agentSessions.js';
import { isChatViewTitleActionContext } from '../../../common/actions/chatActions.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { ChatAgentLocation, ChatModeKind } from '../../../common/constants.js';
import { IChatMode, IChatModes, IChatModeService, ICustomAgentInfo } from '../../../common/chatModes.js';
import { IHandOff } from '../../../common/promptSyntax/promptFileParser.js';
import { Target } from '../../../common/promptSyntax/promptTypes.js';
import { MockChatWidgetService, createCircularChatWidget } from '../widget/mockChatWidget.js';
import { MockChatModeService } from '../../common/mockChatModeService.js';
import { IChatService } from '../../../common/chatService/chatService.js';

interface IExecuteHandoffResult {
	success: boolean;
	targetMode?: string;
	error?: string;
}


async function runCommandAsync<T>(handler: Function, ...args: unknown[]): Promise<T> {
	return await handler(...args) as unknown as T;
}

function createMockMode(overrides: Partial<IChatMode> & { id: string; kind: ChatModeKind }): IChatMode {
	return {
		name: constObservable(overrides.id),
		label: constObservable(overrides.id),
		icon: constObservable(undefined),
		description: constObservable(undefined),
		isBuiltin: overrides.isBuiltin ?? false,
		target: constObservable(Target.Undefined),
		...overrides,
	} as IChatMode;
}

suite('OpenModePickerAction keybinding', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		store.add(registerAction2(OpenModePickerAction));
	});

	function createResolver(os: OperatingSystem, overrides: ResolvedKeybindingItem[] = []): KeybindingResolver {
		const items: ResolvedKeybindingItem[] = [];
		for (const item of KeybindingsRegistry.getDefaultKeybindingsForOS(os)) {
			if (item.command === OpenModePickerAction.ID && item.keybinding) {
				const resolved = USLayoutResolvedKeybinding.resolveKeybinding(item.keybinding, os)[0];
				items.push(new ResolvedKeybindingItem(resolved, item.command, item.commandArgs, item.when ?? undefined, true, null, false));
			}
		}
		return new KeybindingResolver(items, overrides, () => { });
	}

	function resolve(resolver: KeybindingResolver, chord: string, values: Record<string, ContextKeyValue> = {}) {
		const context = {
			[ChatContextKeys.enabled.key]: true,
			[ChatContextKeys.inChatInput.key]: true,
			[ChatContextKeys.location.key]: ChatAgentLocation.Chat,
			...values,
		};
		const result = resolver.resolve({
			getValue: <T extends ContextKeyValue = ContextKeyValue>(key: string) => context[key] as T,
		}, [], chord);
		return result.kind === ResultKind.KbFound ? result.commandId : undefined;
	}

	for (const [os, platform, chord] of [
		[OperatingSystem.Windows, 'Windows', 'ctrl+.'],
		[OperatingSystem.Linux, 'Linux', 'ctrl+.'],
		[OperatingSystem.Macintosh, 'macOS', 'meta+.'],
	] as const) {
		test(`yields to paste and drop selectors without changing ordinary chat or editor shortcuts (${platform})`, () => {
			const resolver = createResolver(os);
			assert.deepStrictEqual({
				chat: resolve(resolver, chord),
				paste: resolve(resolver, chord, { [pasteWidgetVisibleCtx.key]: true }),
				drop: resolve(resolver, chord, { [dropWidgetVisibleCtx.key]: true }),
				editor: resolve(resolver, chord, { [ChatContextKeys.inChatInput.key]: false }),
				inlineChat: resolve(resolver, chord, { [ChatContextKeys.location.key]: ChatAgentLocation.EditorInline }),
				aiDisabled: resolve(resolver, chord, { [ChatContextKeys.enabled.key]: false }),
			}, {
				chat: OpenModePickerAction.ID,
				paste: undefined,
				drop: undefined,
				editor: undefined,
				inlineChat: undefined,
				aiDisabled: undefined,
			});
		});

		test(`preserves an explicit user binding while a paste selector is visible (${platform})`, () => {
			const keybinding = decodeKeybinding(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Period, os);
			assert.ok(keybinding);
			const resolved = USLayoutResolvedKeybinding.resolveKeybinding(keybinding, os)[0];
			const override = new ResolvedKeybindingItem(resolved, OpenModePickerAction.ID, undefined, ChatContextKeys.inChatInput, false, null, false);
			const resolver = createResolver(os, [override]);
			const customChord = resolved.getDispatchChords()[0];
			assert.ok(customChord);
			assert.strictEqual(resolve(resolver, customChord, { [pasteWidgetVisibleCtx.key]: true }), OpenModePickerAction.ID);
		});
	}
});

suite('OpenDelegationPickerAction', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function getState(values: Record<string, ContextKeyValue>) {
		const action = new OpenDelegationPickerAction();
		const context = {
			getValue: <T extends ContextKeyValue = ContextKeyValue>(key: string) => values[key] as T,
		};
		assert.ok(Array.isArray(action.desc.menu));
		const menu = action.desc.menu.find(item => item.id === MenuId.ChatInputSecondary);
		assert.ok(menu?.when);
		assert.ok(action.desc.precondition);
		return {
			visible: menu.when.evaluate(context),
			enabled: action.desc.precondition.evaluate(context),
		};
	}

	const context = {
		[ChatContextKeys.enabled.key]: true,
		[ChatContextKeys.location.key]: ChatAgentLocation.Chat,
		[ChatContextKeys.chatSessionIsEmpty.key]: false,
		[ChatContextKeys.chatSessionSupportsDelegation.key]: false,
		[AGENT_HOST_EXISTING_SESSION_HARNESS_PICKER_ENABLED_CONTEXT_KEY.key]: false,
	};

	for (const sessionType of [AgentSessionProviders.AgentHostCopilot, AgentSessionProviders.AgentHostClaude, AgentSessionProviders.AgentHostCodex, 'agent-host-custom', 'remote-test-host-copilot']) {
		test(`gates the disabled editor harness for ${sessionType}`, () => {
			const values = {
				...context,
				[ChatContextKeys.agentSessionType.key]: sessionType,
				[IsSessionsWindowContext.key]: false,
			};
			assert.deepStrictEqual({
				disabled: getState(values),
				disabledBeforeRegistration: getState({ ...values, [ChatContextKeys.chatSessionSupportsDelegation.key]: true }),
				enabled: getState({ ...values, [AGENT_HOST_EXISTING_SESSION_HARNESS_PICKER_ENABLED_CONTEXT_KEY.key]: true }),
				enabledBeforeRegistration: getState({
					...values,
					[AGENT_HOST_EXISTING_SESSION_HARNESS_PICKER_ENABLED_CONTEXT_KEY.key]: true,
					[ChatContextKeys.chatSessionSupportsDelegation.key]: true,
				}),
			}, {
				disabled: { visible: false, enabled: false },
				disabledBeforeRegistration: { visible: false, enabled: false },
				enabled: { visible: true, enabled: false },
				enabledBeforeRegistration: { visible: true, enabled: false },
			});
		});

		test(`never shows the existing-session harness for ${sessionType} in the Agents window`, () => {
			const values = {
				...context,
				[ChatContextKeys.agentSessionType.key]: sessionType,
				[IsSessionsWindowContext.key]: true,
			};
			assert.deepStrictEqual({
				disabled: getState(values),
				disabledBeforeRegistration: getState({ ...values, [ChatContextKeys.chatSessionSupportsDelegation.key]: true }),
				enabled: getState({ ...values, [AGENT_HOST_EXISTING_SESSION_HARNESS_PICKER_ENABLED_CONTEXT_KEY.key]: true }),
				enabledBeforeRegistration: getState({
					...values,
					[AGENT_HOST_EXISTING_SESSION_HARNESS_PICKER_ENABLED_CONTEXT_KEY.key]: true,
					[ChatContextKeys.chatSessionSupportsDelegation.key]: true,
				}),
			}, {
				disabled: { visible: false, enabled: false },
				disabledBeforeRegistration: { visible: false, enabled: false },
				enabled: { visible: false, enabled: false },
				enabledBeforeRegistration: { visible: false, enabled: false },
			});
		});
	}

	test('preserves non-Agent-Host visibility and delegation', () => {
		const values = { ...context, [ChatContextKeys.agentSessionType.key]: AgentSessionProviders.Local, [ChatContextKeys.chatSessionSupportsDelegation.key]: true };
		assert.deepStrictEqual({
			localDisabled: getState(values),
			localEnabled: getState({ ...values, [AGENT_HOST_EXISTING_SESSION_HARNESS_PICKER_ENABLED_CONTEXT_KEY.key]: true }),
			unsupported: getState({ ...values, [ChatContextKeys.chatSessionSupportsDelegation.key]: false }),
			agentsWindow: getState({ ...values, [IsSessionsWindowContext.key]: true }),
			editingInput: getState({ ...values, [ChatContextKeys.currentlyEditingInput.key]: true }),
			editingRequest: getState({ ...values, [ChatContextKeys.currentlyEditing.key]: true }),
		}, {
			localDisabled: { visible: true, enabled: true },
			localEnabled: { visible: true, enabled: true },
			unsupported: { visible: false, enabled: false },
			agentsWindow: { visible: false, enabled: true },
			editingInput: { visible: true, enabled: false },
			editingRequest: { visible: true, enabled: false },
		});
	});

	test('preserves AI, chat location, quick chat, and empty-session visibility guards', () => {
		const values = {
			...context,
			[ChatContextKeys.agentSessionType.key]: AgentSessionProviders.AgentHostCopilot,
			[AGENT_HOST_EXISTING_SESSION_HARNESS_PICKER_ENABLED_CONTEXT_KEY.key]: true,
		};
		assert.deepStrictEqual({
			aiDisabled: getState({ ...values, [ChatContextKeys.enabled.key]: false }).visible,
			quickChat: getState({ ...values, [ChatContextKeys.inQuickChat.key]: true }).visible,
			editorInline: getState({ ...values, [ChatContextKeys.location.key]: ChatAgentLocation.EditorInline }).visible,
			emptySession: getState({ ...values, [ChatContextKeys.chatSessionIsEmpty.key]: true }).visible,
		}, {
			aiDisabled: false,
			quickChat: false,
			editorInline: false,
			emptySession: false,
		});
	});

	test('leaves harness selection enabled for new Agent Host sessions', () => {
		const action = new OpenSessionTargetPickerAction();
		const values = {
			...context,
			[ChatContextKeys.agentSessionType.key]: AgentSessionProviders.AgentHostCopilot,
			[ChatContextKeys.chatSessionIsEmpty.key]: true,
		};
		assert.ok(action.desc.precondition);
		assert.strictEqual(action.desc.precondition.evaluate({
			getValue: <T extends ContextKeyValue = ContextKeyValue>(key: string) => values[key] as T,
		}), true);
	});
});

suite('Chat input picker placement', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function getMenus(action: Action2, values: Record<string, ContextKeyValue>): string[] {
		const context = {
			getValue: <T extends ContextKeyValue = ContextKeyValue>(key: string) => values[key] as T,
		};
		const menus = Array.isArray(action.desc.menu) ? action.desc.menu : action.desc.menu ? [action.desc.menu] : [];
		return menus
			.filter(menu => !menu.when || menu.when.evaluate(context))
			.map(menu => menu.id === MenuId.ChatInput ? 'input' : menu.id === MenuId.ChatInputSecondary ? 'belowInput' : menu.id.id);
	}

	test('shows the pickers below the input while its toolbars are in line with its text', () => {
		const values = {
			[ChatContextKeys.enabled.key]: true,
			[ChatContextKeys.location.key]: ChatAgentLocation.Chat,
			[ChatContextKeys.chatModeKind.key]: ChatModeKind.Agent,
		};
		const cloudSession = {
			[ChatContextKeys.chatSessionHasModels.key]: true,
			[ChatContextKeys.chatSessionType.key]: AgentSessionProviders.Cloud,
			[ChatContextKeys.lockedToCodingAgent.key]: true,
		};
		const getPlacement = (values: Record<string, ContextKeyValue>) => ({
			mode: getMenus(new OpenModePickerAction(), values),
			model: getMenus(new OpenModelPickerAction(), values),
			tools: getMenus(new ConfigureToolsAction(), values),
			cloudSessionOptions: getMenus(new ChatSessionPrimaryPickerAction(), { ...values, ...cloudSession }),
		});
		assert.deepStrictEqual({
			default: getPlacement(values),
			inlineToolbars: getPlacement({ ...values, [ChatContextKeys.inputToolbarsInline.key]: true }),
		}, {
			default: { mode: ['input'], model: ['input'], tools: ['input'], cloudSessionOptions: ['input'] },
			inlineToolbars: { mode: ['belowInput'], model: ['belowInput'], tools: ['belowInput'], cloudSessionOptions: ['belowInput'] },
		});
	});
});

suite('GetHandoffsAction', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;

	let chatExecuteActions: DisposableStore;
	suiteSetup(() => {
		chatExecuteActions = registerChatExecuteActions();
	});

	suiteTeardown(() => {
		chatExecuteActions.dispose();
	});

	setup(() => {
		instantiationService = store.add(new TestInstantiationService());
	});

	test('should return all modes when no sourceCustomAgent is specified', async () => {
		const askMode = createMockMode({ id: 'ask', kind: ChatModeKind.Ask, isBuiltin: true });
		const planMode = createMockMode({
			id: 'plan',
			kind: ChatModeKind.Agent,
			handOffs: observableValue('handOffs', [
				{ agent: 'implement', label: 'Start', prompt: 'go' } satisfies IHandOff,
			]),
		});

		instantiationService.set(IChatModeService, new MockChatModeService({ builtin: [askMode], custom: [planMode] }));

		const handler = CommandsRegistry.getCommand(GetHandoffsActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<ICustomAgentInfo[]>(handler, instantiationService);
		assert.strictEqual(result.length, 2);
		assert.strictEqual(result[0].name, 'ask');
		assert.strictEqual(result[0].handoffs.length, 0);
		assert.strictEqual(result[1].name, 'plan');
		assert.strictEqual(result[1].handoffs.length, 1);
	});

	test('should filter by sourceCustomAgent (case-insensitive)', async () => {
		const askMode = createMockMode({ id: 'ask', kind: ChatModeKind.Ask, isBuiltin: true });
		const planMode = createMockMode({
			id: 'plan',
			kind: ChatModeKind.Agent,
			handOffs: observableValue('handOffs', [
				{ agent: 'implement', label: 'Start', prompt: 'go' } satisfies IHandOff,
			]),
		});

		instantiationService.set(IChatModeService, new MockChatModeService({ builtin: [askMode], custom: [planMode] }));

		const handler = CommandsRegistry.getCommand(GetHandoffsActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<ICustomAgentInfo[]>(handler, instantiationService, { sourceCustomAgent: 'Plan' });
		assert.deepStrictEqual(result.length, 1);
		assert.strictEqual(result[0].name, 'plan');
		assert.strictEqual(result[0].handoffs.length, 1);
	});

	test('should return empty array for non-matching sourceCustomAgent', async () => {
		const askMode = createMockMode({ id: 'ask', kind: ChatModeKind.Ask, isBuiltin: true });

		instantiationService.set(IChatModeService, new MockChatModeService({ builtin: [askMode], custom: [] }));

		const handler = CommandsRegistry.getCommand(GetHandoffsActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<ICustomAgentInfo[]>(handler, instantiationService, { sourceCustomAgent: 'nonexistent' });
		assert.deepStrictEqual(result, []);
	});
});

suite('ExecuteHandoffAction', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;

	let chatExecuteActions: DisposableStore;
	suiteSetup(() => {
		chatExecuteActions = registerChatExecuteActions();
	});

	suiteTeardown(() => {
		chatExecuteActions.dispose();
	});

	setup(() => {
		instantiationService = store.add(new TestInstantiationService());
	});

	const testHandoffs: IHandOff[] = [
		{ agent: 'implement', label: 'Start Implementation', prompt: 'Implement the plan', send: true },
		{ agent: 'agent', label: 'Open in Editor', prompt: 'Open it' },
	];

	const planMode = createMockMode({
		id: 'plan',
		kind: ChatModeKind.Agent,
		handOffs: observableValue('handOffs', testHandoffs),
	});

	function createMockWidget(currentMode: IChatMode, chatModes: IChatModes): { widget: Partial<IChatWidget>; executeHandoffCalls: IHandOff[] } {
		const executeHandoffCalls: IHandOff[] = [];
		const widget: Partial<IChatWidget> = {
			input: {
				currentModeObs: constObservable(currentMode),
				currentChatModesObs: constObservable(chatModes),
			} as IChatWidget['input'],
			executeHandoff: async (handoff: IHandOff) => {
				executeHandoffCalls.push(handoff);
			},
		};
		return { widget, executeHandoffCalls };
	}

	test('should return error when neither id nor label is provided', async () => {
		const handler = CommandsRegistry.getCommand(ExecuteHandoffActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<IExecuteHandoffResult>(handler, instantiationService, {});
		assert.deepStrictEqual(result, { success: false, error: 'Either id or label is required' });
	});

	test('should return error when no widget is found', async () => {
		instantiationService.set(IChatWidgetService, new MockChatWidgetService());
		instantiationService.set(IChatModeService, new MockChatModeService());

		const handler = CommandsRegistry.getCommand(ExecuteHandoffActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<IExecuteHandoffResult>(handler, instantiationService, { id: 'implement:start-implementation' });
		assert.strictEqual(result.success, false);
		assert.ok(result.error?.includes('No chat widget found'));
	});

	test('should fall back to lastFocusedWidget when sessionResource is omitted', async () => {
		const chatModeService = new MockChatModeService();
		const { widget, executeHandoffCalls } = createMockWidget(planMode, await chatModeService.getLocalModes());

		const mockWidgetService = new class extends MockChatWidgetService {
			override readonly lastFocusedWidget = widget as IChatWidget;
		};

		instantiationService.set(IChatWidgetService, mockWidgetService);
		instantiationService.set(IChatModeService, chatModeService);

		const handler = CommandsRegistry.getCommand(ExecuteHandoffActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<IExecuteHandoffResult>(handler, instantiationService, { id: 'implement:start-implementation' });
		assert.deepStrictEqual(result, { success: true, targetMode: 'implement' });
		assert.strictEqual(executeHandoffCalls.length, 1);
		assert.strictEqual(executeHandoffCalls[0].label, 'Start Implementation');
	});

	test('should resolve widget by sessionResource', async () => {
		const chatModeService = new MockChatModeService({ builtin: [], custom: [planMode] });
		const { widget, executeHandoffCalls } = createMockWidget(planMode, await chatModeService.getLocalModes());
		const sessionUri = URI.parse('test://session/1');

		const mockWidgetService = new class extends MockChatWidgetService {
			override getWidgetBySessionResource(resource: URI) {
				return resource.toString() === sessionUri.toString() ? widget as IChatWidget : undefined;
			}
		};

		instantiationService.set(IChatWidgetService, mockWidgetService);
		instantiationService.set(IChatModeService, chatModeService);

		const handler = CommandsRegistry.getCommand(ExecuteHandoffActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<IExecuteHandoffResult>(handler, instantiationService, {
			id: 'implement:start-implementation',
			sessionResource: sessionUri.toString(),
		});
		assert.deepStrictEqual(result, { success: true, targetMode: 'implement' });
		assert.strictEqual(executeHandoffCalls.length, 1);
	});

	test('should match by id (primary)', async () => {
		const chatModeService = new MockChatModeService();
		const { widget, executeHandoffCalls } = createMockWidget(planMode, await chatModeService.getLocalModes());

		const mockWidgetService = new class extends MockChatWidgetService {
			override readonly lastFocusedWidget = widget as IChatWidget;
		};

		instantiationService.set(IChatWidgetService, mockWidgetService);
		instantiationService.set(IChatModeService, chatModeService);

		const handler = CommandsRegistry.getCommand(ExecuteHandoffActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<IExecuteHandoffResult>(handler, instantiationService, { id: 'agent:open-in-editor' });
		assert.deepStrictEqual(result, { success: true, targetMode: 'agent' });
		assert.strictEqual(executeHandoffCalls[0].label, 'Open in Editor');
	});

	test('should fall back to label match when id is not provided', async () => {
		const chatModeService = new MockChatModeService();
		const { widget, executeHandoffCalls } = createMockWidget(planMode, await chatModeService.getLocalModes());

		const mockWidgetService = new class extends MockChatWidgetService {
			override readonly lastFocusedWidget = widget as IChatWidget;
		};

		instantiationService.set(IChatWidgetService, mockWidgetService);
		instantiationService.set(IChatModeService, chatModeService);

		const handler = CommandsRegistry.getCommand(ExecuteHandoffActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<IExecuteHandoffResult>(handler, instantiationService, { label: 'start implementation' });
		assert.deepStrictEqual(result, { success: true, targetMode: 'implement' });
		assert.strictEqual(executeHandoffCalls[0].prompt, 'Implement the plan');
	});

	test('should return error for non-matching identifier', async () => {
		const chatModeService = new MockChatModeService();
		const { widget } = createMockWidget(planMode, await chatModeService.getLocalModes());

		const mockWidgetService = new class extends MockChatWidgetService {
			override readonly lastFocusedWidget = widget as IChatWidget;
		};

		instantiationService.set(IChatWidgetService, mockWidgetService);
		instantiationService.set(IChatModeService, chatModeService);

		const handler = CommandsRegistry.getCommand(ExecuteHandoffActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<IExecuteHandoffResult>(handler, instantiationService, { id: 'nonexistent:thing' });
		assert.strictEqual(result.success, false);
		assert.ok(result.error?.includes('nonexistent:thing'));
	});

	test('should resolve sourceCustomAgent to look up handoffs from a different mode', async () => {
		const askMode = createMockMode({ id: 'ask', kind: ChatModeKind.Ask, isBuiltin: true });
		const modeService = new MockChatModeService({ builtin: [askMode], custom: [planMode] });
		const { widget, executeHandoffCalls } = createMockWidget(askMode, await modeService.getLocalModes()); // widget is in "ask" mode (no handoffs)

		const mockWidgetService = new class extends MockChatWidgetService {
			override readonly lastFocusedWidget = widget as IChatWidget;
		};

		// The plan mode has handoffs; sourceCustomAgent overrides the widget's current mode
		instantiationService.set(IChatWidgetService, mockWidgetService);
		instantiationService.set(IChatModeService, modeService);

		const handler = CommandsRegistry.getCommand(ExecuteHandoffActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<IExecuteHandoffResult>(handler, instantiationService, {
			id: 'implement:start-implementation',
			sourceCustomAgent: 'plan',
		});
		assert.deepStrictEqual(result, { success: true, targetMode: 'implement' });
		assert.strictEqual(executeHandoffCalls.length, 1);
	});

	test('should return error when source mode has no handoffs', async () => {

		const askMode = createMockMode({ id: 'ask', kind: ChatModeKind.Ask, isBuiltin: true });
		const chatModeService = new MockChatModeService({ builtin: [askMode], custom: [] });
		const { widget } = createMockWidget(askMode, await chatModeService.getLocalModes()); // widget is in "ask" mode (no handoffs)

		const mockWidgetService = new class extends MockChatWidgetService {
			override readonly lastFocusedWidget = widget as IChatWidget;
		};

		instantiationService.set(IChatWidgetService, mockWidgetService);
		instantiationService.set(IChatModeService, chatModeService);

		const handler = CommandsRegistry.getCommand(ExecuteHandoffActionId)?.handler;
		assert.ok(handler);

		const result = await runCommandAsync<IExecuteHandoffResult>(handler, instantiationService, { id: 'implement:start-implementation' });
		assert.strictEqual(result.success, false);
		assert.ok(result.error?.includes('No handoffs available'));
	});
});

suite('SwitchToNextPinnedModelAction', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;

	let chatExecuteActions: DisposableStore;
	suiteSetup(() => {
		chatExecuteActions = registerChatExecuteActions();
	});

	suiteTeardown(() => {
		chatExecuteActions.dispose();
	});

	setup(() => {
		instantiationService = store.add(new TestInstantiationService());
	});

	test('invokes switchToNextPinnedModel on the last focused widget', async () => {
		let switchCalls = 0;
		const mockWidget = {
			input: {
				switchToNextPinnedModel: () => {
					switchCalls++;
				}
			}
		} as unknown as IChatWidget;

		const mockWidgetService = new class extends MockChatWidgetService {
			override readonly lastFocusedWidget = mockWidget;
		};

		instantiationService.set(IChatWidgetService, mockWidgetService);

		const handler = CommandsRegistry.getCommand('workbench.action.chat.switchToNextPinnedModel')?.handler;
		assert.ok(handler);

		await runCommandAsync<void>(handler, instantiationService);
		assert.strictEqual(switchCalls, 1);
	});

	test('is a no-op when there is no focused widget', async () => {
		instantiationService.set(IChatWidgetService, new MockChatWidgetService());

		const handler = CommandsRegistry.getCommand('workbench.action.chat.switchToNextPinnedModel')?.handler;
		assert.ok(handler);

		await runCommandAsync<void>(handler, instantiationService);
	});
});

suite('ChatSubmitAction', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;

	let chatExecuteActions: DisposableStore;
	suiteSetup(() => {
		chatExecuteActions = registerChatExecuteActions();
	});

	suite('Transcript preparation execute actions', () => {
		function createServices() {
			const services = store.add(new TestInstantiationService());
			services.set(IChatWidgetService, new MockChatWidgetService());
			services.set(ITelemetryService, NullTelemetryService);
			services.set(ILogService, new NullLogService());
			return services;
		}

		test('Stop cancels preparation without a view model or cancelling a normal request', async () => {
			const services = createServices();
			const calls: string[] = [];
			services.stub(IChatService, {
				cancelCurrentRequestForSession: async () => { calls.push('request'); },
			});
			const widget = upcastPartial<IChatWidget>({
				cancelTranscriptProgress: () => { calls.push('preparation'); return true; },
			});
			await services.invokeFunction(accessor => new CancelAction().run(accessor, { widget }));
			assert.deepStrictEqual(calls, ['preparation']);
		});

		test('Stop continues to cancel ordinary requests once preparation clears', async () => {
			const services = createServices();
			const calls: string[] = [];
			services.stub(IChatService, {
				cancelCurrentRequestForSession: async () => { calls.push('request'); },
			});
			const widget = upcastPartial<IChatWidget>({
				viewModel: upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource: URI.parse('test:session') }),
				cancelTranscriptProgress: () => false,
			});
			await services.invokeFunction(accessor => new CancelAction().run(accessor, { widget }));
			assert.deepStrictEqual(calls, ['request']);
		});

		test('preparation suppresses Send, queue and steer while showing the normal Stop action', () => {
			const stop = new CancelAction();
			assert.ok(Array.isArray(stop.desc.menu));
			const stopMenu = stop.desc.menu.find(menu => menu.id === MenuId.ChatExecute)!;
			const values: Record<string, ContextKeyValue> = {
				[ChatContextKeys.transcriptProgressActive.key]: true,
				[ChatContextKeys.inputHasText.key]: true,
				[ChatContextKeys.inputHasSendableContent.key]: true,
				[ChatContextKeys.chatSessionOptionsValid.key]: true,
				[ChatContextKeys.chatModeKind.key]: ChatModeKind.Agent,
			};
			const context = { getValue: <T extends ContextKeyValue = ContextKeyValue>(key: string) => values[key] as T };
			const send = new ChatSubmitAction();
			const editSend = new ChatEditingSessionSubmitAction();
			const queue = new ChatQueueMessageAction();
			const steer = new ChatSteerWithMessageAction();
			const state = () => ({
				stop: stopMenu.when!.evaluate(context),
				send: send.desc.precondition!.evaluate(context),
				editSend: editSend.desc.precondition!.evaluate(context),
				queue: queue.desc.precondition!.evaluate(context),
				steer: steer.desc.precondition!.evaluate(context),
			});
			const preparing = state();
			values[ChatContextKeys.transcriptProgressActive.key] = false;
			const idle = state();
			values[ChatContextKeys.hasActiveRequest.key] = true;
			values[ChatContextKeys.requestInProgress.key] = true;
			assert.deepStrictEqual({ preparing, idle, requesting: state() }, {
				preparing: { stop: true, send: false, editSend: false, queue: false, steer: false },
				idle: { stop: false, send: true, editSend: true, queue: true, steer: true },
				requesting: { stop: true, send: false, editSend: false, queue: true, steer: true },
			});
		});

		test('direct Send and Stop and Send calls do not dispatch or alter preparation', async () => {
			const services = createServices();
			const calls: string[] = [];
			const widget = upcastPartial<IChatWidget>({
				isTranscriptProgressActive: true,
				acceptInput: async () => { calls.push('send'); return undefined; },
				cancelTranscriptProgress: () => { calls.push('cancel'); return true; },
			});
			await services.invokeFunction(accessor => new ChatSubmitAction().run(accessor, { widget }));
			await services.invokeFunction(accessor => new ChatSubmitAction().run(accessor, { widget, acceptInputOptions: { cancelCurrentRequest: true } }));
			assert.deepStrictEqual(calls, []);
		});
	});

	suiteTeardown(() => {
		chatExecuteActions.dispose();
	});

	setup(() => {
		instantiationService = store.add(new TestInstantiationService());
	});

	test('passes acceptInputOptions to the widget', async () => {
		let acceptedOptions: unknown;
		const widget = {
			input: {
				pendingDelegationTarget: undefined,
			} as IChatWidget['input'],
			acceptInput: async (_query: string | undefined, options: IChatAcceptInputOptions | undefined) => {
				acceptedOptions = options;
				return undefined;
			},
		} satisfies Partial<IChatWidget>;

		instantiationService.set(ITelemetryService, NullTelemetryService);
		instantiationService.set(IChatWidgetService, new MockChatWidgetService());

		const handler = CommandsRegistry.getCommand(ChatSubmitAction.ID)?.handler;
		assert.ok(handler);

		await runCommandAsync<void>(handler, instantiationService, {
			widget: widget as IChatWidget,
			acceptInputOptions: { cancelCurrentRequest: true },
		});

		assert.deepStrictEqual(acceptedOptions, { cancelCurrentRequest: true });
	});
});

suite('createChatInputToolbarContext', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps the live widget for built-in actions and serializes as the chat view context', () => {
		const sessionResource = URI.parse('vscode-chat-session://local/session');
		const inputUri = URI.parse('vscode-chat-input:input-1');
		const widget = createCircularChatWidget(inputUri, sessionResource);
		const widgetWithoutSession = createCircularChatWidget(inputUri, undefined);
		const contexts = [createChatInputToolbarContext(widget), createChatInputToolbarContext(widgetWithoutSession)];
		const [serialized, serializedWithoutSession] = revive<unknown[]>(JSON.parse(JSON.stringify(contexts)));

		assert.throws(() => JSON.stringify({ widget }), TypeError);
		assert.deepStrictEqual({
			liveWidgets: contexts[0].widget === widget && contexts[1].widget === widgetWithoutSession,
			serialized: isChatViewTitleActionContext(serialized) ? { sessionResource: serialized.sessionResource.toString(), inputUri: serialized.inputUri?.toString() } : serialized,
			serializedWithoutSession,
		}, {
			liveWidgets: true,
			serialized: { sessionResource: sessionResource.toString(), inputUri: inputUri.toString() },
			serializedWithoutSession: null,
		});
	});
});

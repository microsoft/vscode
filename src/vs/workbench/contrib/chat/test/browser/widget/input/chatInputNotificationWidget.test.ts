/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { IStringDictionary } from '../../../../../../../base/common/collections.js';
import { IDisposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { constObservable, IObservable, observableValue } from '../../../../../../../base/common/observable.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { Schemas } from '../../../../../../../base/common/network.js';
import type { AgentChatInputState } from '../../../../../../../platform/agentHost/common/meta/agentHostChatInputState.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { IAccessibilityService } from '../../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { ICommandEvent, ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { SyncDescriptor } from '../../../../../../../platform/instantiation/common/descriptors.js';
import { getSingletonServiceDescriptors } from '../../../../../../../platform/instantiation/common/extensions.js';
import { ServiceCollection } from '../../../../../../../platform/instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../../../../../platform/log/common/log.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService, OpenOptions } from '../../../../../../../platform/opener/common/opener.js';
import { ITelemetryService } from '../../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../../platform/telemetry/common/telemetryUtils.js';
import { TestTelemetryService as RecordingTelemetryService } from '../../../../../../../platform/telemetry/test/common/testTelemetryService.js';
import { defaultButtonStyles } from '../../../../../../../platform/theme/browser/defaultStyles.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { ChatInputNotificationActionKind, ChatInputNotificationSeverity, IChatInputNotification, IChatInputNotificationBody, IChatInputNotificationContext, IChatInputNotificationModelState, IChatInputNotificationService, matchesModelIdentifier } from '../../../../browser/widget/input/chatInputNotificationService.js';
import { ChatInputPart } from '../../../../browser/widget/input/chatInputPart.js';
import { ChatInputNotificationWidget, IChatInputNotificationDelegate, IChatInputNotificationModelSelection } from '../../../../browser/widget/input/chatInputNotificationWidget.js';
import { isByokModel } from '../../../../common/chatSelectedModel.js';
import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier, ILanguageModelConfigurationSchema } from '../../../../common/languageModels.js';
import { localChatSessionType, SessionType } from '../../../../common/chatSessionsService.js';
import { getChatSessionType } from '../../../../common/model/chatUri.js';
import { getCopilotHarnessIntroductionContent } from '../../../../browser/agentSessions/copilotHarnessIntroduction.js';
import { AgentHostChatInputState } from '../../../../browser/agentSessions/agentHost/agentHostChatInputState.js';

class TestCommandService implements ICommandService {
	declare readonly _serviceBrand: undefined;

	readonly onWillExecuteCommand: Event<ICommandEvent> = Event.None;
	readonly onDidExecuteCommand: Event<ICommandEvent> = Event.None;

	readonly executed: { readonly id: string; readonly args: readonly unknown[] }[] = [];

	async executeCommand(id: string, ...args: unknown[]): Promise<undefined> {
		this.executed.push({ id, args });
		return undefined;
	}
}

class RecordingLogService extends NullLogService {
	private readonly _onError = new Emitter<void>();
	readonly onError = this._onError.event;

	override error(): void {
		this._onError.fire();
	}

	override dispose(): void {
		this._onError.dispose();
		super.dispose();
	}
}

suite('ChatInputNotificationWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function context(overrides: Partial<IChatInputNotificationContext> = {}): IChatInputNotificationContext {
		return {
			sessionType: undefined,
			sessionResource: undefined,
			deferredNotificationsEnabled: true,
			isTransientChat: false,
			sessionStarted: false,
			modelState: { currentModel: undefined, models: [] },
			...overrides,
		};
	}

	function showForNonByokModels(context: IChatInputNotificationContext): boolean {
		return !context.modelState.currentModel || !isByokModel(context.modelState.currentModel.metadata);
	}

	function modelSelection(options: {
		readonly state?: IObservable<IChatInputNotificationModelState>;
		readonly currentModel?: ILanguageModelChatMetadataAndIdentifier;
		readonly models?: readonly ILanguageModelChatMetadataAndIdentifier[];
		readonly openPicker?: () => void;
		readonly selectModel?: (modelIdentifier: string) => boolean;
		readonly applyModelConfiguration?: (modelIdentifier: string, values: IStringDictionary<unknown>) => Promise<void>;
	} = {}): IChatInputNotificationModelSelection {
		return {
			state: options.state ?? constObservable({ currentModel: options.currentModel, models: options.models ?? [] }),
			openPicker: options.openPicker ?? (() => { }),
			selectModel: options.selectModel ?? (() => true),
			applyModelConfiguration: options.applyModelConfiguration,
		};
	}

	function createNotificationService(logService?: ILogService): IChatInputNotificationService {
		const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IChatInputNotificationService)?.[1];
		assert.ok(descriptor);
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		if (logService) {
			instantiationService.stub(ILogService, logService);
		}

		const childInstantiationService = store.add(instantiationService.createChild(new ServiceCollection(
			[IChatInputNotificationService, new SyncDescriptor(descriptor.ctor, descriptor.staticArguments)]
		)));
		const notificationService = childInstantiationService.get(IChatInputNotificationService);
		store.add(notificationService as IChatInputNotificationService & IDisposable);
		return notificationService;
	}

	test('keeps the blocking conversation notice above a session warning until input is available', () => {
		const notificationService = createNotificationService();
		const sessionResource = URI.parse('agent-host-codex:/locked');
		const input = observableValue<AgentChatInputState | undefined>('input', { kind: 'checking' });
		store.add(new AgentHostChatInputState(sessionResource, input, async () => { }, notificationService));
		notificationService.setNotification({
			id: 'sandbox-warning',
			severity: ChatInputNotificationSeverity.Warning,
			message: 'Sandboxing is unavailable in this environment',
			description: undefined,
			actions: [],
			dismissible: true,
			autoDismissOnMessage: false,
			sessionResources: [sessionResource],
		});
		const snapshot = () => {
			const notice = notificationService.getActiveNotification();
			return { message: notice?.message, actions: notice?.actions.map(action => action.label) };
		};
		const checking = snapshot();
		input.set({ kind: 'blocked', error: { errorType: 'CodexThreadInUse', message: 'Thread is in use' } }, undefined);
		const locked = snapshot();
		input.set({ kind: 'checking' }, undefined);
		const rechecking = snapshot();
		input.set(undefined, undefined);
		assert.deepStrictEqual({ checking, locked, rechecking, available: snapshot() }, {
			checking: { message: 'Checking Conversation', actions: [] },
			locked: { message: 'This chat is open in another app', actions: ['Retry'] },
			rechecking: { message: 'This chat is open in another app', actions: ['Retry'] },
			available: { message: 'Sandboxing is unavailable in this environment', actions: [] },
		});
	});

	test('reactively applies session type filter when pending delegation target changes', () => {
		const currentSessionType = observableValue<string | undefined>('currentSessionType', localChatSessionType);
		const notificationService = createNotificationService();
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(IChatInputNotificationService, notificationService);
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);

		const widget = store.add(instantiationService.createInstance(ChatInputNotificationWidget, { modelTargetChatSessionType: currentSessionType }));

		notificationService.setNotification({
			id: 'local-only',
			severity: ChatInputNotificationSeverity.Info,
			message: 'Local only',
			description: undefined,
			actions: [],
			dismissible: false,
			autoDismissOnMessage: false,
			sessionTypes: [localChatSessionType],
		});

		assert.strictEqual(widget.domNode.querySelector('.chat-input-notification-header')?.textContent, 'Local only');

		currentSessionType.set(SessionType.AgentHostCopilot, undefined);
		assert.strictEqual(widget.domNode.querySelector('.chat-input-notification-header'), null);

		currentSessionType.set(localChatSessionType, undefined);
		assert.strictEqual(widget.domNode.querySelector('.chat-input-notification-header')?.textContent, 'Local only');
	});

	test('reports visibility changes when a notification is shown and hidden', () => {
		const currentSessionType = observableValue<string | undefined>('currentSessionType', localChatSessionType);
		const visibilityChanges: boolean[] = [];
		const notificationService = createNotificationService();
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(IChatInputNotificationService, notificationService);
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);

		store.add(instantiationService.createInstance(ChatInputNotificationWidget, {
			modelTargetChatSessionType: currentSessionType,
			onDidChangeVisibility: visible => visibilityChanges.push(visible),
		}));

		notificationService.setNotification({
			id: 'local-only',
			severity: ChatInputNotificationSeverity.Info,
			message: 'Local only',
			description: undefined,
			actions: [],
			dismissible: false,
			autoDismissOnMessage: false,
			sessionTypes: [localChatSessionType],
		});
		currentSessionType.set(SessionType.AgentHostCopilot, undefined);

		assert.deepStrictEqual(visibilityChanges, [true, false]);
	});

	test('reactively applies session resource filter when the session changes', () => {
		const firstSession = URI.parse('vscode-chat-session://agent-host-copilotcli/session-1');
		const secondSession = URI.parse('vscode-chat-session://agent-host-copilotcli/session-2');
		const currentSessionType = observableValue<string | undefined>('currentSessionType', SessionType.AgentHostCopilot);
		const currentSessionResource = observableValue<URI | undefined>('currentSessionResource', firstSession);
		const notificationService = createNotificationService();
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(IChatInputNotificationService, notificationService);
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);

		const widget = store.add(instantiationService.createInstance(ChatInputNotificationWidget, {
			modelTargetChatSessionType: currentSessionType,
			sessionResource: currentSessionResource,
		}));

		notificationService.setNotification({
			id: 'first-session-only',
			severity: ChatInputNotificationSeverity.Info,
			message: 'First session only',
			description: undefined,
			actions: [],
			dismissible: false,
			autoDismissOnMessage: false,
			sessionResources: [firstSession],
		});

		assert.strictEqual(widget.domNode.querySelector('.chat-input-notification-header')?.textContent, 'First session only');
		currentSessionResource.set(secondSession, undefined);
		assert.strictEqual(widget.domNode.querySelector('.chat-input-notification-header'), null);
	});

	test('reactively filters notifications deferred for new users without hiding other notifications', () => {
		const deferredNotificationsEnabled = observableValue('deferredNotificationsEnabled', false);
		const notificationService = createNotificationService();
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(IChatInputNotificationService, notificationService);
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);

		const widget = store.add(instantiationService.createInstance(ChatInputNotificationWidget, { deferredNotificationsEnabled }));
		notificationService.setNotification({
			id: 'ordinary',
			severity: ChatInputNotificationSeverity.Info,
			message: 'Ordinary notification',
			description: undefined,
			actions: [],
			dismissible: false,
			autoDismissOnMessage: false,
		});
		notificationService.setNotification({
			id: 'promotion',
			severity: ChatInputNotificationSeverity.Info,
			message: 'Model promotion',
			description: undefined,
			actions: [],
			dismissible: false,
			autoDismissOnMessage: false,
			when: context => context.deferredNotificationsEnabled,
		});

		const renderedText = () => widget.domNode.querySelector('.chat-input-notification-header')?.textContent;
		const before = renderedText();
		deferredNotificationsEnabled.set(true, undefined);

		assert.deepStrictEqual({ before, after: renderedText() }, {
			before: 'Ordinary notification',
			after: 'Model promotion',
		});
	});

	test('skips notifications that opt out of transient chats without hiding others', () => {
		const isTransientChat = observableValue('isTransientChat', false);
		const { notificationService, widget } = createWidget({ delegate: { isTransientChat } });
		showNotification(notificationService, { id: 'ordinary', message: 'Ordinary notification', actions: [] });
		showNotification(notificationService, { id: 'promotion', message: 'Model promotion', actions: [], when: context => !context.isTransientChat });

		const persistent = widget.domNode.querySelector('.chat-input-notification-header')?.textContent;
		isTransientChat.set(true, undefined);

		assert.deepStrictEqual({ persistent, transient: widget.domNode.querySelector('.chat-input-notification-header')?.textContent }, {
			persistent: 'Model promotion',
			transient: 'Ordinary notification',
		});
	});

	test('reactively hides notifications that opt out of started sessions', () => {
		const sessionStarted = observableValue('sessionStarted', false);
		const { widget, notificationService } = createWidget({ delegate: { sessionStarted } });
		showNotification(notificationService, { id: 'ordinary', message: 'Ordinary notification', actions: [] });
		showNotification(notificationService, { id: 'promotion', message: 'Model promotion', actions: [], when: context => !context.sessionStarted });

		const rendered = () => widget.domNode.querySelector('.chat-input-notification-header')?.textContent;
		const before = rendered();
		sessionStarted.set(true, undefined);

		assert.deepStrictEqual({ before, after: rendered() }, {
			before: 'Model promotion',
			after: 'Ordinary notification',
		});
	});

	test('reactively hides notifications that opt out of BYOK models', () => {
		const modelState = observableValue<IChatInputNotificationModelState>('modelState', { currentModel: undefined, models: [] });
		const { widget, notificationService } = createWidget({ delegate: { modelSelection: modelSelection({ state: modelState }) } });
		showNotification(notificationService, { id: 'ordinary', message: 'Ordinary notification', actions: [] });
		showNotification(notificationService, { id: 'quota', message: 'Credits at 88%', actions: [], when: showForNonByokModels });

		const rendered = () => widget.domNode.querySelector('.chat-input-notification-header')?.textContent;
		// An unresolved selection must not withhold the notification.
		const unresolved = rendered();
		modelState.set({ currentModel: makeModel('copilot', false), models: [] }, undefined);
		const copilot = rendered();
		modelState.set({ currentModel: makeModel('customendpoint', true), models: [] }, undefined);
		const byok = rendered();
		modelState.set({ currentModel: makeModel('copilot', false), models: [] }, undefined);

		assert.deepStrictEqual({ unresolved, copilot, byok, backToCopilot: rendered() }, {
			unresolved: 'Credits at 88%',
			copilot: 'Credits at 88%',
			byok: 'Ordinary notification',
			backToCopilot: 'Credits at 88%',
		});
	});

	test('standard workbench defers notifications for the first session only', () => {
		const deferredNotificationsEnabled = observableValue('deferredNotificationsEnabled', true);
		let hasSessions = false;
		const harness = {
			environmentService: { isSessionsWindow: false },
			options: { isSessionsWindow: false },
			chatService: { hasSessions: () => hasSessions },
			_deferredNotificationsEnabled: deferredNotificationsEnabled,
			_isFirstWorkbenchSession: undefined as boolean | undefined,
		};
		const update = Reflect.get(ChatInputPart.prototype, 'updateDeferredNotificationsEligibility') as (
			this: typeof harness,
			event?: { previousSessionResource: URI | undefined; currentSessionResource: URI | undefined },
		) => void;
		const untitled = URI.parse('agent-host-copilotcli:/untitled-1');
		const materialized = URI.parse('agent-host-copilotcli:/session-1');
		const second = URI.parse('agent-host-copilotcli:/session-2');

		update.call(harness);
		const firstSession = deferredNotificationsEnabled.get();
		hasSessions = true;
		update.call(harness, { previousSessionResource: untitled, currentSessionResource: materialized });
		const materializedFirstSession = deferredNotificationsEnabled.get();
		update.call(harness, { previousSessionResource: materialized, currentSessionResource: second });

		assert.deepStrictEqual({
			firstSession,
			materializedFirstSession,
			secondSession: deferredNotificationsEnabled.get(),
		}, {
			firstSession: false,
			materializedFirstSession: false,
			secondSession: true,
		});
	});

	test('session chats bypass the workbench first-session gate, in the Agents window and in other windows', () => {
		const update = Reflect.get(ChatInputPart.prototype, 'updateDeferredNotificationsEligibility') as (
			this: object,
			event?: { previousSessionResource: URI | undefined; currentSessionResource: URI | undefined },
		) => void;
		const enabledFor = (isSessionsWindow: boolean, isSessionsChat: boolean) => {
			const deferredNotificationsEnabled = observableValue('deferredNotificationsEnabled', false);
			update.call({
				environmentService: { isSessionsWindow },
				options: { isSessionsWindow: isSessionsChat },
				chatService: { hasSessions: () => false },
				_deferredNotificationsEnabled: deferredNotificationsEnabled,
				_isFirstWorkbenchSession: undefined as boolean | undefined,
			});
			return deferredNotificationsEnabled.get();
		};

		assert.deepStrictEqual({ agentsWindow: enabledFor(true, true), sessionChatInEditorWindow: enabledFor(false, true) }, { agentsWindow: true, sessionChatInEditorWindow: true });
	});

	test('renders markdown descriptions as rich content', () => {
		const notificationService = createNotificationService();
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(IChatInputNotificationService, notificationService);
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);

		const widget = store.add(instantiationService.createInstance(ChatInputNotificationWidget, undefined));

		notificationService.setNotification({
			id: 'markdown-description',
			severity: ChatInputNotificationSeverity.Info,
			message: 'Cache is stale',
			description: new MarkdownString('Consider a new chat. [Learn more](https://aka.ms/learn)'),
			actions: [],
			dismissible: false,
			autoDismissOnMessage: false,
		});

		const description = widget.domNode.querySelector('.chat-input-notification-description');
		const link = description?.querySelector('a');
		assert.deepStrictEqual({
			text: description?.textContent,
			markdown: !!description?.querySelector('.chat-input-notification-description-markdown'),
			linkText: link?.textContent,
			linkHref: link?.getAttribute('data-href') ?? link?.getAttribute('href'),
		}, {
			text: 'Consider a new chat. Learn more',
			markdown: true,
			linkText: 'Learn more',
			linkHref: 'https://aka.ms/learn',
		});
	});

	test('separates markdown description paragraphs and keeps a single paragraph compact', () => {
		const { notificationService, widget } = createWidget();
		document.body.appendChild(widget.domNode);
		store.add(toDisposable(() => widget.domNode.remove()));

		const show = (text: string) => {
			showNotification(notificationService, {
				id: 'sandbox-confirmation',
				severity: ChatInputNotificationSeverity.Warning,
				message: 'Sandboxing needs a security setting changed',
				description: new MarkdownString(text),
				actions: [],
			});
			const description = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-description');
			assert.ok(description);
			return description;
		};

		const warning = 'This lowers a security setting for every program.';
		const [diagnostic, confirmation] = show(`AppArmor: Operation not permitted\n\n${warning}`).querySelectorAll('p');
		const separated = (width: number) => {
			widget.domNode.style.width = `${width}px`;
			const first = diagnostic.getBoundingClientRect();
			return first.height > 0 && confirmation.getBoundingClientRect().top >= first.bottom;
		};
		const narrow = separated(240);
		const wide = separated(900);
		const single = show(warning);
		const lineHeight = parseFloat(dom.getWindow(single).getComputedStyle(single).lineHeight);
		assert.deepStrictEqual({ narrow, wide, singleHeight: single.offsetHeight }, { narrow: true, wide: true, singleHeight: lineHeight });
	});

	test('escaped diagnostic text is selectable and support links open with mouse and keyboard', () => {
		const notificationService = createNotificationService();
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(IChatInputNotificationService, notificationService);
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		const opened: { link: string; allowCommands: boolean | readonly string[] | undefined }[] = [];
		instantiationService.stub(IOpenerService, {
			open: async (link: URI | string, options?: OpenOptions) => {
				opened.push({ link: link.toString(), allowCommands: options?.allowCommands });
				return true;
			},
		});

		const container = dom.append(document.body, dom.$('.monaco-workbench'));
		instantiationService.stub(IMarkdownRendererService, instantiationService.createInstance(MarkdownRendererService));
		store.add(toDisposable(() => container.remove()));
		const widget = store.add(instantiationService.createInstance(ChatInputNotificationWidget, undefined));
		container.appendChild(widget.domNode);
		const url = 'https://aka.ms/ghcp-sandbox-os-support';
		const reason = `Update Windows: ${url} [not a command](command:evil) <b>literal</b>`;
		notificationService.setNotification({
			id: 'sandbox-diagnostic',
			severity: ChatInputNotificationSeverity.Warning,
			message: 'Sandboxing is unavailable in this environment',
			description: new MarkdownString().appendText('Update Windows: ').appendLink(url, url).appendText(' [not a command](command:evil) <b>literal</b>'),
			actions: [],
			dismissible: true,
			autoDismissOnMessage: false,
		});

		const title = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-title');
		const description = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-description');
		const link = description?.querySelector('a');
		assert.ok(title && description && link);
		link.click();
		link.focus();
		const focused = document.activeElement === link;
		link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		const titleStyle = dom.getWindow(title).getComputedStyle(title);
		const descriptionStyle = dom.getWindow(description).getComputedStyle(description);
		assert.deepStrictEqual({
			text: description.textContent?.replace(/\u00a0/g, ' '),
			links: description.querySelectorAll('a').length,
			titleSelection: titleStyle.userSelect || titleStyle.getPropertyValue('-webkit-user-select'),
			descriptionSelection: descriptionStyle.userSelect || descriptionStyle.getPropertyValue('-webkit-user-select'),
			focused,
			opened,
		}, {
			text: reason,
			links: 1,
			titleSelection: 'text',
			descriptionSelection: 'text',
			focused: true,
			opened: [{ link: url, allowCommands: false }, { link: url, allowCommands: false }],
		});
	});

	test('auto-dismiss on message only applies to the sending session', () => {
		const firstSession = URI.parse('vscode-chat-session://agent-host-copilotcli/session-1');
		const secondSession = URI.parse('vscode-chat-session://agent-host-copilotcli/session-2');
		const notificationService = createNotificationService();

		for (const [id, sessionResource] of [['first', firstSession], ['second', secondSession]] as const) {
			notificationService.setNotification({
				id,
				severity: ChatInputNotificationSeverity.Info,
				message: 'Cache is stale',
				description: undefined,
				actions: [],
				dismissible: true,
				autoDismissOnMessage: true,
				sessionResources: [sessionResource],
			});
		}

		notificationService.handleMessageSent(context({ sessionType: SessionType.AgentHostCopilot, sessionResource: firstSession }));

		assert.deepStrictEqual({
			inFirstSession: notificationService.getActiveNotification(n => n.id === 'first')?.id,
			inSecondSession: notificationService.getActiveNotification(n => n.id === 'second')?.id,
		}, {
			inFirstSession: undefined,
			inSecondSession: 'second',
		});
	});

	test('auto-dismiss respects input-instance ownership even when two inputs show the same session', () => {
		const notificationService = createNotificationService();
		const sessionResource = URI.from({ scheme: SessionType.AgentHostCopilot, path: '/untitled-session' });
		const owner = URI.from({ scheme: Schemas.vscodeChatInput, path: '/owner' });
		const other = URI.from({ scheme: Schemas.vscodeChatInput, path: '/other' });
		notificationService.setNotification({
			id: 'owned', inputUri: owner, sessionResources: [sessionResource],
			severity: ChatInputNotificationSeverity.Info, message: 'Owned notice', description: undefined,
			actions: [], dismissible: true, autoDismissOnMessage: true,
		});
		notificationService.handleMessageSent(context({ sessionResource, inputUri: other }));
		const afterOtherInput = notificationService.getActiveNotification()?.id;
		notificationService.handleMessageSent(context({ sessionResource, inputUri: owner }));
		assert.deepStrictEqual({ afterOtherInput, afterOwner: notificationService.getActiveNotification() }, {
			afterOtherInput: 'owned', afterOwner: undefined,
		});
	});

	test('logs a producer dismissal failure without leaving the notice active', () => {
		const log = store.add(new RecordingLogService());
		const notificationService = createNotificationService(log);
		let errors = 0;
		store.add(log.onError(() => errors++));
		notificationService.setNotification({
			id: 'owned', severity: ChatInputNotificationSeverity.Info, message: 'Owned notice', description: undefined,
			actions: [], dismissible: true, autoDismissOnMessage: false,
			onDismiss: () => { throw new Error('dismiss failed'); },
		});
		notificationService.dismissNotification('owned');
		assert.deepStrictEqual({ errors, active: notificationService.getActiveNotification() }, { errors: 1, active: undefined });
	});

	test('auto-dismiss on message applies the sending input predicate', () => {
		const notificationService = createNotificationService();
		const notification: IChatInputNotification = {
			id: 'quota',
			severity: ChatInputNotificationSeverity.Info,
			message: 'Credits at 90%',
			description: undefined,
			actions: [],
			dismissible: true,
			autoDismissOnMessage: true,
			when: showForNonByokModels,
		};
		notificationService.setNotification(notification);
		notificationService.announceRendered(notification, notification);
		const announcedById = Reflect.get(notificationService, '_announcedById') as Map<string, string>;

		notificationService.handleMessageSent(context({ modelState: { currentModel: makeModel('customendpoint', true), models: [] } }));
		const afterByokMessage = notificationService.getActiveNotification()?.id;
		const announcedAfterByokMessage = announcedById.has(notification.id);
		notificationService.handleMessageSent(context({ modelState: { currentModel: makeModel('copilot', false), models: [] } }));

		assert.deepStrictEqual({
			afterByokMessage,
			announcedAfterByokMessage,
			afterCopilotMessage: notificationService.getActiveNotification()?.id,
			announcedAfterCopilotMessage: announcedById.has(notification.id),
		}, {
			afterByokMessage: 'quota',
			announcedAfterByokMessage: true,
			afterCopilotMessage: undefined,
			announcedAfterCopilotMessage: false,
		});
	});

	/**
	 * A notification service mock that records the notifications forwarded to
	 * {@link IChatInputNotificationService.announceRendered} and applies the
	 * `getActiveNotification` filter, so tests can observe exactly what a chat
	 * input would render and announce for its session.
	 */
	function createRecordingNotificationService() {
		const notifications = new Map<string, IChatInputNotification>();
		const announced: { notification: IChatInputNotification | undefined; body: IChatInputNotificationBody | undefined }[] = [];
		const dismissed: string[] = [];
		const onDidChange = store.add(new Emitter<void>());
		const onDidDismiss = store.add(new Emitter<string>());
		const service: IChatInputNotificationService = {
			_serviceBrand: undefined,
			onDidChange: onDidChange.event,
			onDidDismiss: onDidDismiss.event,
			setNotification(notification) { notifications.set(notification.id, notification); onDidChange.fire(); },
			deleteNotification(id) { if (notifications.delete(id)) { onDidChange.fire(); } },
			dismissNotification(id) { dismissed.push(id); onDidDismiss.fire(id); },
			getActiveNotification(filter) {
				let active: IChatInputNotification | undefined;
				for (const notification of notifications.values()) {
					if (filter && !filter(notification)) {
						continue;
					}
					active = notification;
				}
				return active;
			},
			refresh() { },
			handleMessageSent() { },
			announceRendered(notification, body) { announced.push({ notification, body }); },
		};
		return { service, announced, dismissed, set: (notification: IChatInputNotification) => service.setNotification(notification) };
	}

	function createWidget(options: {
		delegate?: IChatInputNotificationDelegate;
		commandService?: ICommandService;
		telemetryService?: ITelemetryService;
		logService?: ILogService;
		accessibilityService?: IAccessibilityService;
	} = {}) {
		const notificationService = createRecordingNotificationService();
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(IChatInputNotificationService, notificationService.service);
		instantiationService.stub(ICommandService, options.commandService ?? new TestCommandService());
		instantiationService.stub(ITelemetryService, options.telemetryService ?? NullTelemetryService);
		if (options.logService) {
			instantiationService.stub(ILogService, options.logService);
		}
		if (options.accessibilityService) {
			instantiationService.stub(IAccessibilityService, options.accessibilityService);
		}
		const widget = store.add(instantiationService.createInstance(ChatInputNotificationWidget, options.delegate));
		return { notificationService, widget };
	}

	function makeModel(vendor: string, isBYOK: boolean, id = 'test-model'): ILanguageModelChatMetadataAndIdentifier {
		return {
			identifier: `${vendor}/${id}`,
			metadata: { id, vendor, family: id, isBYOK } as ILanguageModelChatMetadata,
		};
	}

	test('warning and error borders close around the banner without changing the quiet information frame', () => {
		const { notificationService, widget } = createWidget();
		document.body.appendChild(widget.domNode);
		store.add(toDisposable(() => widget.domNode.remove()));
		widget.domNode.style.setProperty('--vscode-strokeThickness', '1px');
		widget.domNode.style.setProperty('--vscode-editorWarning-foreground', 'rgb(200, 150, 0)');
		widget.domNode.style.setProperty('--vscode-editorError-foreground', 'rgb(200, 0, 0)');
		const borders = [ChatInputNotificationSeverity.Warning, ChatInputNotificationSeverity.Error, ChatInputNotificationSeverity.Info].map(severity => {
			notificationService.set({
				id: 'frame', severity, message: 'Message', description: undefined, actions: [],
				dismissible: false, autoDismissOnMessage: false,
			});
			const style = dom.getWindow(widget.domNode).getComputedStyle(widget.domNode);
			return { width: style.borderBottomWidth, closed: style.borderBottomWidth === style.borderTopWidth && style.borderBottomColor === style.borderTopColor };
		});
		assert.deepStrictEqual(borders, [{ width: '1px', closed: true }, { width: '1px', closed: true }, { width: '0px', closed: false }]);
	});

	test('shows a non-dismissible required-model warning and clears it when a model becomes available', () => {
		const state = observableValue<IChatInputNotificationModelState>('models', {
			currentModel: undefined, models: [], agentModelPolicyError: 'The agent requires an available model.',
		});
		const { widget } = createWidget({ delegate: { modelSelection: modelSelection({ state }) } });
		const blocked = {
			message: widget.domNode.textContent?.includes('The agent requires an available model.'),
			dismiss: widget.domNode.querySelector('[aria-label="Dismiss"]') !== null,
		};
		state.set({ currentModel: undefined, models: [] }, undefined);
		assert.deepStrictEqual({ blocked, cleared: widget.domNode.textContent }, {
			blocked: { message: true, dismiss: false }, cleared: '',
		});
	});

	test('only marks a banner shown when its host becomes visible', () => {
		const hostVisible = observableValue('hostVisible', false);
		const inputUri = URI.parse('test-input:/first');
		const sessionResource = URI.parse('remote-host-copilot:/session');
		const telemetryService = new RecordingTelemetryService();
		const { notificationService, widget } = createWidget({
			delegate: {
				hostVisible,
				inputUri,
				sessionResource: constObservable(sessionResource),
				modelTargetChatSessionType: constObservable('remote-host-copilot'),
			},
			telemetryService,
		});
		let shown = 0;
		let shownContext: IChatInputNotificationContext | undefined;
		showNotification(notificationService, {
			id: 'promo', message: 'Sale', actions: [], onDidShow: context => {
				shown++;
				shownContext = context;
			}
		});
		const contents = widget.domNode.firstChild;
		const whileHidden = shown;
		hostVisible.set(true, undefined);
		hostVisible.set(false, undefined);
		hostVisible.set(true, undefined);
		assert.deepStrictEqual({
			whileHidden,
			shown,
			sameContents: widget.domNode.firstChild === contents,
			impressions: telemetryService.events.filter(event => event.name === 'chatInputNotificationShown').length,
		}, { whileHidden: 0, shown: 1, sameContents: true, impressions: 1 });
		assert.deepStrictEqual(shownContext, context({ inputUri, sessionResource, sessionType: 'remote-host-copilot' }));
	});

	function clickAction(widget: ChatInputNotificationWidget): void {
		const button = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-action-button');
		assert.ok(button);
		button.click();
	}

	function showNotification(
		notificationService: ReturnType<typeof createRecordingNotificationService>,
		notification: Pick<IChatInputNotification, 'id' | 'message' | 'actions'> & Partial<IChatInputNotification>,
	): void {
		notificationService.set({
			severity: ChatInputNotificationSeverity.Info,
			description: undefined,
			dismissible: true,
			autoDismissOnMessage: false,
			...notification,
		});
	}

	test('action commands execute with provided args', async () => {
		const commandService = new TestCommandService();
		const { notificationService, widget } = createWidget({ commandService });
		showNotification(notificationService, {
			id: 'promo',
			message: 'Promo',
			actions: [{ kind: ChatInputNotificationActionKind.Command, label: 'Use', commandId: 'test.usePromo', commandArgs: [{ modelIdentifier: 'm' }] }],
		});

		const didDismiss = Event.toPromise(notificationService.service.onDidDismiss);
		clickAction(widget);
		await didDismiss;

		assert.deepStrictEqual(commandService.executed, [{ id: 'test.usePromo', args: [{ modelIdentifier: 'm' }] }]);
		assert.strictEqual(notificationService.dismissed.join(','), 'promo');
	});

	test('supports a leading primary action and a keyboard-reachable Ignore button with managed hover', () => {
		const { notificationService, widget } = createWidget();
		showNotification(notificationService, {
			id: 'parallel', message: 'Run agents side by side',
			actions: [{
				kind: ChatInputNotificationActionKind.Command, label: 'Open Agents Window', commandId: 'test.open', primary: true,
			}, {
				kind: ChatInputNotificationActionKind.Command, label: 'Ignore', commandId: 'test.ignore', primary: false, tooltip: 'Don\'t Show Again',
			}],
		});
		const buttons = [...widget.domNode.querySelectorAll<HTMLElement>('.chat-input-notification-action-button')];
		assert.deepStrictEqual(buttons.map(button => ({
			label: button.textContent,
			secondary: button.classList.contains('secondary'),
			background: button.style.backgroundColor,
			tabIndex: button.tabIndex,
			description: button.getAttribute('aria-description'),
		})), [
			{ label: 'Open Agents Window', secondary: false, background: defaultButtonStyles.buttonBackground, tabIndex: 0, description: null },
			{ label: 'Ignore', secondary: true, background: '', tabIndex: 0, description: 'Don\'t Show Again' },
		]);
		assert.ok(widget.domNode.querySelector('.chat-input-notification-dismiss'));
	});

	test('uses explicit accessible labels for icon-only actions', () => {
		const { notificationService, widget } = createWidget();
		showNotification(notificationService, {
			id: 'feedback',
			message: 'Copilot preview',
			actions: [{
				kind: ChatInputNotificationActionKind.Command,
				label: '$(thumbsup)',
				ariaLabel: 'Helpful',
				iconOnly: true,
				tooltip: 'Helpful',
				commandId: 'test.helpful',
			}],
		});
		const button = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-action-button');
		assert.deepStrictEqual({
			icon: !!button?.querySelector('.codicon-thumbsup'),
			iconOnly: button?.classList.contains('icon-only'),
			compactActions: widget.domNode.querySelector('.chat-input-notification-actions')?.classList.contains('compact'),
			ariaLabel: button?.getAttribute('aria-label'),
			description: button?.getAttribute('aria-description'),
		}, {
			icon: true,
			iconOnly: true,
			compactActions: true,
			ariaLabel: 'Copilot preview Helpful',
			description: null,
		});
	});

	for (const leading of [false, true]) {
		test(`renders ${leading ? 'split' : 'grouped'} filled actions with a header dismiss button`, () => {
			const { notificationService, widget } = createWidget();
			showNotification(notificationService, {
				id: 'feedback',
				message: 'Copilot preview',
				actions: [{
					kind: ChatInputNotificationActionKind.Command,
					label: 'Learn More',
					commandId: 'test.learnMore',
					primary: false,
					leading,
					filled: true,
				}, {
					kind: ChatInputNotificationActionKind.Command,
					label: '$(thumbsup) Got it!',
					ariaLabel: 'Got it!',
					commandId: 'test.gotIt',
					primary: true,
				}],
			});
			const actions = widget.domNode.querySelector('.chat-input-notification-actions');
			const buttons = [...widget.domNode.querySelectorAll<HTMLElement>('.chat-input-notification-action-button')];
			const dismiss = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-header .chat-input-notification-dismiss');
			buttons[0].dispatchEvent(new MouseEvent('mouseover'));
			const hoverBackground = buttons[0].style.backgroundColor;
			buttons[0].dispatchEvent(new MouseEvent('mouseout'));

			assert.deepStrictEqual({
				split: actions?.classList.contains('split'),
				buttons: buttons.map(button => ({
					label: button.textContent,
					leading: button.classList.contains('leading'),
					filled: button.classList.contains('filled'),
					secondary: button.classList.contains('secondary'),
					background: button.style.backgroundColor,
					foreground: button.style.color,
					ariaLabel: button.ariaLabel,
					tabIndex: button.tabIndex,
				})),
				hoverBackground,
				dismiss: { ariaLabel: dismiss?.ariaLabel, tabIndex: dismiss?.tabIndex },
			}, {
				split: leading,
				buttons: [
					{ label: 'Learn More', leading, filled: true, secondary: true, background: defaultButtonStyles.buttonSecondaryBackground, foreground: defaultButtonStyles.buttonSecondaryForeground, ariaLabel: 'Copilot preview Learn More', tabIndex: 0 },
					{ label: 'Got it!', leading: false, filled: false, secondary: false, background: defaultButtonStyles.buttonBackground, foreground: defaultButtonStyles.buttonForeground, ariaLabel: 'Copilot preview Got it!', tabIndex: 0 },
				],
				hoverBackground: defaultButtonStyles.buttonSecondaryHoverBackground,
				dismiss: { ariaLabel: 'Dismiss notification', tabIndex: 0 },
			});
		});
	}

	test('renders the original feedback layout with a leading outlined action and no header dismiss', () => {
		const { notificationService, widget } = createWidget();
		const content = getCopilotHarnessIntroductionContent('current', 'feedback');
		showNotification(notificationService, {
			id: 'feedback',
			message: content.title,
			actions: content.actions,
			dismissible: content.dismissible,
		});
		const actions = widget.domNode.querySelector('.chat-input-notification-actions');
		assert.deepStrictEqual({
			split: actions?.classList.contains('split'),
			compact: actions?.classList.contains('compact'),
			dismiss: !!widget.domNode.querySelector('.chat-input-notification-dismiss'),
			buttons: [...widget.domNode.querySelectorAll<HTMLElement>('.chat-input-notification-action-button')].map(button => ({
				label: button.textContent,
				leading: button.classList.contains('leading'),
				outlined: button.classList.contains('outlined'),
				filled: button.classList.contains('filled'),
				iconOnly: button.classList.contains('icon-only'),
				ariaLabel: button.ariaLabel,
				tabIndex: button.tabIndex,
			})),
		}, {
			split: true,
			compact: true,
			dismiss: false,
			buttons: [
				{ label: 'Learn More', leading: true, outlined: true, filled: false, iconOnly: false, ariaLabel: 'You\'re using a new Copilot experience Learn More', tabIndex: 0 },
				{ label: 'Got it!', leading: false, outlined: false, filled: false, iconOnly: false, ariaLabel: 'You\'re using a new Copilot experience Got it!', tabIndex: 0 },
				{ label: '', leading: false, outlined: false, filled: false, iconOnly: true, ariaLabel: 'You\'re using a new Copilot experience Not Helpful', tabIndex: 0 },
			],
		});
	});

	test('actions without explicit commandArgs are executed with empty args', async () => {
		const commandService = new TestCommandService();
		const { notificationService, widget } = createWidget({ commandService });
		showNotification(notificationService, {
			id: 'info',
			message: 'Info',
			actions: [{ kind: ChatInputNotificationActionKind.Command, label: 'Upgrade', commandId: 'test.upgrade' }],
		});

		const didDismiss = Event.toPromise(notificationService.service.onDidDismiss);
		clickAction(widget);
		await didDismiss;

		assert.deepStrictEqual(commandService.executed, [{ id: 'test.upgrade', args: [] }]);
		assert.strictEqual(notificationService.dismissed.join(','), 'info');
	});

	test('keep-open actions execute without dismissing the notification', async () => {
		const commandService = new TestCommandService();
		const { notificationService, widget } = createWidget({ commandService });
		showNotification(notificationService, {
			id: 'setup',
			message: 'Setup',
			actions: [{ kind: ChatInputNotificationActionKind.Command, label: 'Sign In', commandId: 'test.signIn', keepOpen: true }],
		});

		clickAction(widget);
		await Promise.resolve();
		await Promise.resolve();

		assert.deepStrictEqual({
			executed: commandService.executed,
			dismissed: notificationService.dismissed,
		}, {
			executed: [{ id: 'test.signIn', args: [] }],
			dismissed: [],
		});
	});

	test('catches rejected command actions', async () => {
		const logService = store.add(new RecordingLogService());
		const commandService = new class extends TestCommandService {
			override async executeCommand(id: string, ...args: unknown[]): Promise<undefined> {
				await super.executeCommand(id, ...args);
				throw new Error('command failed');
			}
		};

		const { notificationService, widget } = createWidget({ commandService, logService });
		showNotification(notificationService, {
			id: 'rejected-command',
			message: 'Rejected command',
			actions: [{ kind: ChatInputNotificationActionKind.Command, label: 'Run', commandId: 'test.reject' }],
			dismissible: false,
		});

		const didLogError = Event.toPromise(logService.onError);
		clickAction(widget);
		await didLogError;

		assert.deepStrictEqual(commandService.executed, [{ id: 'test.reject', args: [] }]);
	});

	test('switch-to-model actions use the rendering input delegate', async () => {
		const telemetryService = new RecordingTelemetryService();
		const switchedModels: string[] = [];
		let pickerOpenCount = 0;
		const model = makeModel('vendor', false, 'model');
		const { notificationService, widget } = createWidget({
			telemetryService,
			delegate: {
				modelSelection: modelSelection({
					models: [model],
					selectModel: modelIdentifier => {
						switchedModels.push(modelIdentifier);
						return true;
					},
					openPicker: () => pickerOpenCount++,
				}),
			},
		});

		showNotification(notificationService, {
			id: 'promo',
			message: 'Promo',
			actions: [{ label: 'Try Model', kind: ChatInputNotificationActionKind.SwitchToModel, matchesModel: matchesModelIdentifier(model.identifier) }],
		});

		clickAction(widget);
		await Promise.resolve();

		assert.deepStrictEqual({
			switchedModels,
			pickerOpenCount,
			actionEvents: telemetryService.events.filter(event => event.name === 'chatInputNotificationAction').map(event => event.data),
		}, {
			switchedModels: ['vendor/model'],
			pickerOpenCount: 0,
			actionEvents: [{ id: 'promo', telemetryId: undefined, actionKind: ChatInputNotificationActionKind.SwitchToModel, actionId: '' }],
		});
	});

	/** Clicks a switch-to-model action against one model and reports what the input did. */
	async function runSwitchAction(options: {
		readonly schema: ILanguageModelConfigurationSchema;
		readonly config: IStringDictionary<unknown>;
		readonly selectModel?: (modelIdentifier: string) => boolean;
		readonly applyModelConfiguration?: (modelIdentifier: string, values: IStringDictionary<unknown>) => Promise<void>;
	}): Promise<{ switchedModels: string[]; pickerOpenCount: number }> {
		const switchedModels: string[] = [];
		let pickerOpenCount = 0;
		const model = makeModel('vendor', false, 'model');
		model.metadata = { ...model.metadata, configurationSchema: options.schema };

		const { notificationService, widget } = createWidget({
			delegate: {
				modelSelection: modelSelection({
					models: [model],
					selectModel: modelIdentifier => {
						const switched = options.selectModel?.(modelIdentifier) ?? true;
						if (switched) {
							switchedModels.push(modelIdentifier);
						}
						return switched;
					},
					openPicker: () => pickerOpenCount++,
					applyModelConfiguration: options.applyModelConfiguration,
				}),
			},
		});

		showNotification(notificationService, {
			id: 'promo',
			message: 'Promo',
			actions: [{
				label: 'Try Model',
				kind: ChatInputNotificationActionKind.SwitchToModel,
				matchesModel: matchesModelIdentifier(model.identifier),
				config: options.config,
			}],
		});

		clickAction(widget);
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		return { switchedModels, pickerOpenCount };
	}

	test('configures the model it switched to, dropping keys the model does not declare', async () => {
		const applied: { modelIdentifier: string; values: IStringDictionary<unknown> }[] = [];
		const order: string[] = [];

		await runSwitchAction({
			schema: { properties: { thinkingLevel: { enum: ['low', 'high'] }, contextSize: {} } },
			config: { thinkingLevel: 'high', contextSize: 272000, unknownKey: 1, thinkingLevelTypo: 'high' },
			selectModel: () => { order.push('select'); return true; },
			applyModelConfiguration: async (modelIdentifier, values) => {
				order.push('configure');
				applied.push({ modelIdentifier, values });
			},
		});

		assert.deepStrictEqual({ applied, order }, {
			applied: [{ modelIdentifier: 'vendor/model', values: { thinkingLevel: 'high', contextSize: 272000 } }],
			order: ['select', 'configure'],
		});
	});

	test('does not configure a model it failed to switch to', async () => {
		let applyCount = 0;

		const { switchedModels } = await runSwitchAction({
			schema: { properties: { thinkingLevel: { enum: ['high'] } } },
			config: { thinkingLevel: 'high' },
			selectModel: () => false,
			applyModelConfiguration: async () => { applyCount++; },
		});

		assert.deepStrictEqual({ applyCount, switchedModels }, { applyCount: 0, switchedModels: [] });
	});

	test('switches even when applying configuration fails', async () => {
		const result = await runSwitchAction({
			schema: { properties: { thinkingLevel: { enum: ['high'] } } },
			config: { thinkingLevel: 'high' },
			applyModelConfiguration: async () => { throw new Error('storage failed'); },
		});

		assert.deepStrictEqual(result, { switchedModels: ['vendor/model'], pickerOpenCount: 0 });
	});

	test('an ambiguous unique-match target opens the picker and applies no configuration', async () => {
		let applyCount = 0;
		let pickerOpenCount = 0;
		const switchedModels: string[] = [];
		const first = makeModel('vendor', false, 'model');
		const second = { ...makeModel('vendor', false, 'model'), identifier: 'vendor/model-2' };

		const { notificationService, widget } = createWidget({
			delegate: {
				modelSelection: modelSelection({
					models: [first, second],
					selectModel: modelIdentifier => { switchedModels.push(modelIdentifier); return true; },
					openPicker: () => pickerOpenCount++,
					applyModelConfiguration: async () => { applyCount++; },
				}),
			},
		});

		showNotification(notificationService, {
			id: 'promo',
			message: 'Promo',
			actions: [{
				label: 'Try Model',
				kind: ChatInputNotificationActionKind.SwitchToModel,
				matchesModel: model => model.metadata.id === 'model',
				config: { thinkingLevel: 'high' },
				requireUniqueModel: true,
			}],
		});

		clickAction(widget);
		await new Promise<void>(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual({ switchedModels, applyCount, pickerOpenCount }, {
			switchedModels: [],
			applyCount: 0,
			pickerOpenCount: 1,
		});
	});

	test('resolves and announces body changes from the input model', () => {
		const autoModel = makeModel('copilot', false, 'auto');
		const manualModel = makeModel('copilot', false, 'manual');
		const modelState = observableValue<IChatInputNotificationModelState>('modelState', { currentModel: manualModel, models: [autoModel, manualModel] });
		const { notificationService, widget } = createWidget({
			delegate: {
				modelSelection: modelSelection({ state: modelState }),
			},
		});
		const defaultBody = {
			description: 'Set additional budget.',
			actions: [{ kind: ChatInputNotificationActionKind.Command, label: 'Manage Budget', commandId: 'test.manageBudget' }],
		} as const;
		const switchBody = {
			description: 'Switch to Auto.',
			actions: [{ kind: ChatInputNotificationActionKind.SwitchToModel, label: 'Switch to Auto', matchesModel: (model: ILanguageModelChatMetadataAndIdentifier) => model.metadata.id === 'auto' }],
		} as const;
		const notification = {
			id: 'quota',
			message: 'Credits at 90%',
			...defaultBody,
			resolveBody: (context: IChatInputNotificationContext) => context.modelState.currentModel?.metadata.id === 'auto' ? defaultBody : switchBody,
		} as const;

		showNotification(notificationService, notification);

		const result = (widget: ChatInputNotificationWidget) => ({
			description: widget.domNode.querySelector('.chat-input-notification-description')?.textContent,
			action: widget.domNode.querySelector('.chat-input-notification-action-button')?.textContent,
		});
		const manual = result(widget);
		modelState.set({ currentModel: autoModel, models: [autoModel, manualModel] }, undefined);
		const auto = result(widget);
		modelState.set({ currentModel: manualModel, models: [autoModel, manualModel] }, undefined);
		assert.deepStrictEqual({
			manual,
			auto,
			backToManual: result(widget),
			announced: notificationService.announced.filter(entry => entry.notification).map(entry => entry.body?.description),
		}, {
			manual: { description: 'Switch to Auto.', action: 'Switch to Auto' },
			auto: { description: 'Set additional budget.', action: 'Manage Budget' },
			backToManual: { description: 'Switch to Auto.', action: 'Switch to Auto' },
			announced: ['Switch to Auto.', 'Set additional budget.', 'Switch to Auto.'],
		});
	});

	test('uses the default body when its resolver fails', async () => {
		const logService = store.add(new RecordingLogService());
		const { notificationService, widget } = createWidget({ logService });
		const didLogError = Event.toPromise(logService.onError);

		showNotification(notificationService, {
			id: 'promo',
			message: 'Promo',
			description: 'Ends soon',
			actions: [],
			resolveBody: () => { throw new Error('resolver failed'); },
		});
		await didLogError;

		assert.deepStrictEqual({
			description: widget.domNode.querySelector('.chat-input-notification-description')?.textContent,
			action: widget.domNode.querySelector('.chat-input-notification-action-button'),
		}, {
			description: 'Ends soon',
			action: null,
		});
	});

	test('opens the local model picker when the requested model is unavailable', async () => {
		let pickerOpenCount = 0;
		const { notificationService, widget } = createWidget({
			delegate: {
				modelSelection: modelSelection({ openPicker: () => pickerOpenCount++ }),
			},
		});

		showNotification(notificationService, {
			id: 'promo',
			message: 'Promo',
			description: 'Ends soon',
			actions: [{ label: 'Try Model', kind: ChatInputNotificationActionKind.SwitchToModel, matchesModel: matchesModelIdentifier('missing/model') }],
		});

		clickAction(widget);
		await Promise.resolve();

		assert.strictEqual(pickerOpenCount, 1);
	});

	test('opens the local model picker when direct selection fails', async () => {
		let pickerOpenCount = 0;
		const model = makeModel('vendor', false, 'model');
		const logService = store.add(new RecordingLogService());
		const { notificationService, widget } = createWidget({
			logService,
			delegate: {
				modelSelection: modelSelection({
					models: [model],
					selectModel: () => { throw new Error('selection failed'); },
					openPicker: () => pickerOpenCount++,
				}),
			},
		});

		showNotification(notificationService, {
			id: 'promo',
			message: 'Promo',
			actions: [{ label: 'Try Model', kind: ChatInputNotificationActionKind.SwitchToModel, matchesModel: matchesModelIdentifier(model.identifier) }],
		});

		const didLogError = Event.toPromise(logService.onError);
		clickAction(widget);
		await didLogError;

		assert.strictEqual(pickerOpenCount, 1);
	});

	test('attempts the model picker fallback only once when it fails', async () => {
		const logService = store.add(new RecordingLogService());
		let pickerOpenCount = 0;
		const model = makeModel('vendor', false, 'model');
		const { notificationService, widget } = createWidget({
			logService,
			delegate: {
				modelSelection: modelSelection({
					models: [model],
					selectModel: () => false,
					openPicker: () => {
						pickerOpenCount++;
						throw new Error('picker failed');
					},
				}),
			},
		});
		showNotification(notificationService, {
			id: 'promo',
			message: 'Promo',
			actions: [{ label: 'Try Model', kind: ChatInputNotificationActionKind.SwitchToModel, matchesModel: matchesModelIdentifier(model.identifier) }],
		});

		const didLogError = Event.toPromise(logService.onError);
		clickAction(widget);
		await didLogError;

		assert.strictEqual(pickerOpenCount, 1);
	});

	test('does not render semantic actions unsupported by the input', () => {
		const { notificationService, widget } = createWidget();

		showNotification(notificationService, {
			id: 'promo',
			message: 'Promo',
			actions: [{ label: 'Try Model', kind: ChatInputNotificationActionKind.SwitchToModel, matchesModel: matchesModelIdentifier('vendor/model') }],
		});

		assert.deepStrictEqual({
			header: widget.domNode.querySelector('.chat-input-notification-header')?.textContent,
			action: widget.domNode.querySelector('.chat-input-notification-action-button'),
		}, {
			header: 'Promo',
			action: null,
		});
	});

	test('matches Agent Host notifications against the resource scheme', () => {
		const sessionResource = URI.from({ scheme: 'agent-host-copilotcli', path: '/untitled-session' });
		const { notificationService, widget } = createWidget({
			delegate: { modelTargetChatSessionType: constObservable(getChatSessionType(sessionResource)) },
		});

		showNotification(notificationService, {
			id: 'agent-host-promo',
			message: 'Agent Host promo',
			actions: [],
			sessionTypes: ['agent-host-copilotcli'],
		});

		assert.strictEqual(widget.domNode.querySelector('.chat-input-notification-header')?.textContent, 'Agent Host promo');
	});

	test('matches a notification scoped to both Copilot model targets', () => {
		const currentSessionType = observableValue<string | undefined>('currentSessionType', SessionType.AgentHostCopilot);
		const { notificationService, widget } = createWidget({
			delegate: { modelTargetChatSessionType: currentSessionType },
		});

		showNotification(notificationService, {
			id: 'copilot-model-setup',
			message: 'Choose how you want to use Copilot.',
			actions: [],
			sessionTypes: [SessionType.AgentHostCopilot, SessionType.CopilotCLI],
		});
		const text = () => widget.domNode.querySelector('.chat-input-notification-header')?.textContent;
		const agentHostText = text();
		currentSessionType.set(SessionType.CopilotCLI, undefined);
		const copilotCliText = text();

		assert.deepStrictEqual({
			agentHostText,
			copilotCliText,
		}, {
			agentHostText: 'Choose how you want to use Copilot.',
			copilotCliText: 'Choose how you want to use Copilot.',
		});
	});

	test('announces only the notification rendered in the current session', () => {
		const currentSessionType = observableValue<string | undefined>('currentSessionType', localChatSessionType);
		const notificationService = createRecordingNotificationService();

		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(IChatInputNotificationService, notificationService.service);
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);

		store.add(instantiationService.createInstance(ChatInputNotificationWidget, { modelTargetChatSessionType: currentSessionType }));
		const lastAnnounced = () => notificationService.announced[notificationService.announced.length - 1];

		// A promo scoped to the Copilot harness must not be announced while the
		// input is in the local session.
		notificationService.set({
			id: 'copilot-promo',
			severity: ChatInputNotificationSeverity.Info,
			message: 'Copilot promo',
			description: 'Default body',
			actions: [],
			resolveBody: () => ({ description: 'Agent Host body', actions: [] }),
			dismissible: true,
			autoDismissOnMessage: false,
			sessionTypes: [SessionType.AgentHostCopilot],
		});
		assert.strictEqual(lastAnnounced()?.notification, undefined, 'nothing should be announced in a non-matching session');

		currentSessionType.set(SessionType.AgentHostCopilot, undefined);
		assert.deepStrictEqual({
			id: lastAnnounced()?.notification?.id,
			description: lastAnnounced()?.body?.description,
		}, {
			id: 'copilot-promo',
			description: 'Agent Host body',
		});
	});

	test('a group shows only its highest-priority eligible member; other notifications keep the severity order', () => {
		const notificationService = createNotificationService();
		const notification = (id: string, severity: ChatInputNotificationSeverity, priority?: number): IChatInputNotification => ({
			id, severity, message: id, description: undefined, actions: [], dismissible: true, autoDismissOnMessage: false,
			group: priority === undefined ? undefined : { id: 'feature', priority },
		});
		notificationService.setNotification(notification('running', ChatInputNotificationSeverity.Info, 2));
		// A more severe and more recent member of the group still waits.
		notificationService.setNotification(notification('notLoaded', ChatInputNotificationSeverity.Warning, 0));
		const active = (filter?: (notification: IChatInputNotification) => boolean) => notificationService.getActiveNotification(filter)?.id;
		const grouped = active();
		// A member that doesn't apply to the input doesn't hold the others back.
		const runningNotApplicable = active(candidate => candidate.id !== 'running');
		notificationService.setNotification(notification('quota', ChatInputNotificationSeverity.Error));
		const withUngroupedError = active();
		notificationService.dismissNotification('quota');
		notificationService.dismissNotification('running');
		assert.deepStrictEqual({ grouped, runningNotApplicable, withUngroupedError, afterDismissals: active() }, {
			grouped: 'running',
			runningNotApplicable: 'notLoaded',
			withUngroupedError: 'quota',
			afterDismissals: 'notLoaded',
		});
	});

	test('renders progress as the standard progress bar, labelled, determinate or animated while indeterminate, switching in place on the same bar', () => {
		const { notificationService, widget } = createWidget();
		const report = (percent: number | undefined) => showNotification(notificationService, { id: 'load', message: 'Loading', progress: { percent }, announcementKey: 'loading', actions: [] });
		const bar = () => widget.domNode.querySelector<HTMLElement>('.chat-input-notification-progress .monaco-progress-container[role="progressbar"]');
		const describe = () => {
			const element = bar();
			return element && `${element.getAttribute('aria-label')}: ${element.classList.contains('infinite') ? 'indeterminate' : `${element.getAttribute('aria-valuenow')} of ${element.getAttribute('aria-valuemax')}`}, min ${element.getAttribute('aria-valuemin')}, fill ${element.querySelector<HTMLElement>('.progress-bit')?.style.width}`;
		};
		report(undefined);
		const first = bar();
		const states = [describe()];
		for (const percent of [30, 42.4, undefined]) {
			report(percent);
			states.push(describe());
		}
		const sameBar = bar() === first;
		showNotification(notificationService, { id: 'plain', message: 'Plain', actions: [] });
		assert.deepStrictEqual({ states, sameBar, plain: bar() }, {
			states: ['Loading: indeterminate, min null, fill 2%', 'Loading: 30 of 100, min 0, fill 30%', 'Loading: 42 of 100, min 0, fill 42%', 'Loading: indeterminate, min null, fill 2%'],
			sameBar: true,
			plain: null,
		});
	});

	test('a secondary button action keeps the standard button style, and a disabled one changes its label and state in place', () => {
		const commandService = new TestCommandService();
		const { notificationService, widget } = createWidget({ commandService });
		const container = dom.append(document.body, dom.$('.monaco-workbench'));
		store.add(toDisposable(() => container.remove()));
		container.appendChild(widget.domNode);
		const report = (message: string, cancel: string, disabled: boolean) => showNotification(notificationService, {
			id: 'load',
			message,
			progress: {},
			announcementKey: message,
			actions: [
				{ kind: ChatInputNotificationActionKind.Command, label: 'Details', commandId: 'test.details', primary: false, keepOpen: true },
				{ kind: ChatInputNotificationActionKind.Command, label: cancel, commandId: 'test.cancel', primary: false, filled: true, disabled, keepOpen: true },
			],
		});
		const buttons = () => [...widget.domNode.querySelectorAll<HTMLElement>('.chat-input-notification-action-button')];
		const describe = () => buttons().map(button => ({
			label: button.textContent,
			filled: button.classList.contains('filled'),
			disabled: button.getAttribute('aria-disabled'),
			ariaLabel: button.ariaLabel,
		}));

		report('Loading Example', 'Cancel', false);
		const [details, cancel] = buttons();
		const styles = [details, cancel].map(button => ({ secondary: button.classList.contains('secondary'), background: button.style.backgroundColor, foreground: button.style.color }));
		const running = describe();
		cancel.focus();
		cancel.click();
		report('Cancelling loading Example', 'Cancelling…', true);
		const pending = describe();
		cancel.click();

		assert.deepStrictEqual({
			styles,
			running,
			pending,
			sameButton: buttons()[1] === cancel,
			focused: document.activeElement === cancel,
			executed: commandService.executed.map(entry => entry.id),
		}, {
			// Details reads as text; Cancel is a standard secondary button, like those of a notification toast.
			styles: [
				{ secondary: true, background: '', foreground: '' },
				{ secondary: true, background: defaultButtonStyles.buttonSecondaryBackground, foreground: defaultButtonStyles.buttonSecondaryForeground },
			],
			running: [
				{ label: 'Details', filled: false, disabled: 'false', ariaLabel: 'Loading Example Details' },
				{ label: 'Cancel', filled: true, disabled: 'false', ariaLabel: 'Loading Example Cancel' },
			],
			pending: [
				{ label: 'Details', filled: false, disabled: 'false', ariaLabel: 'Cancelling loading Example Details' },
				{ label: 'Cancelling…', filled: true, disabled: 'true', ariaLabel: 'Cancelling loading Example Cancelling…' },
			],
			sameButton: true,
			focused: true,
			// The disabled button doesn't run its action again.
			executed: ['test.cancel'],
		});
	});

	test('progress updates change the message and bar in place, keep focus on an action, and announce only when the announcement key changes', () => {
		const commandService = new TestCommandService();
		const { notificationService, widget } = createWidget({ commandService });
		const container = dom.append(document.body, dom.$('.monaco-workbench'));
		store.add(toDisposable(() => container.remove()));
		container.appendChild(widget.domNode);
		const report = (message: string, percent: number | undefined, announcementKey: string, operationId: string) => showNotification(notificationService, {
			id: 'download',
			message,
			progress: { percent },
			announcementKey,
			actions: [{ kind: ChatInputNotificationActionKind.Command, label: 'Pause', commandId: 'test.pause', commandArgs: [operationId], keepOpen: true }],
		});
		const button = () => widget.domNode.querySelector<HTMLElement>('.chat-input-notification-action-button');

		report('Downloading: 1 GB of 50 GB', 2, 'downloading', 'op-1');
		const first = button();
		first?.focus();
		report('Downloading: 2 GB of 50 GB', 4, 'downloading', 'op-2');
		const inPlace = {
			sameButton: button() === first,
			focused: document.activeElement === first,
			title: widget.domNode.querySelector('.chat-input-notification-title')?.textContent,
			buttonLabel: first?.ariaLabel,
			value: widget.domNode.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'),
		};
		first?.click();
		// A new phase without the same actions is a new layout: rebuilt, and announced for its key.
		showNotification(notificationService, { id: 'download', message: 'Verifying', progress: {}, announcementKey: 'verifying', actions: [] });

		assert.deepStrictEqual({
			inPlace,
			executed: commandService.executed,
			rebuiltForNewLayout: button() === first,
			announced: notificationService.announced.filter(entry => entry.notification).map(entry => entry.notification?.message),
		}, {
			inPlace: { sameButton: true, focused: true, title: 'Downloading: 2 GB of 50 GB', buttonLabel: 'Downloading: 2 GB of 50 GB Pause', value: '4' },
			// The action runs with the arguments of the update on screen.
			executed: [{ id: 'test.pause', args: ['op-2'] }],
			rebuiltForNewLayout: false,
			announced: ['Downloading: 1 GB of 50 GB', 'Verifying'],
		});
	});

	test('action-only updates on a non-progress notification preserve button identity and focus', () => {
		const commandService = new TestCommandService();
		const { notificationService, widget } = createWidget({ commandService });
		const container = dom.append(document.body, dom.$('.monaco-workbench'));
		store.add(toDisposable(() => container.remove()));
		container.appendChild(widget.domNode);
		const update = (message: string, disabled: boolean, arg: string) => showNotification(notificationService, {
			id: 'policy-helper',
			message,
			description: 'Managed policy could not be refreshed.',
			actions: [{ kind: ChatInputNotificationActionKind.Command, label: 'Recheck Policy', commandId: 'test.recheck', commandArgs: [arg], keepOpen: true, disabled }],
		});
		const button = () => widget.domNode.querySelector<HTMLElement>('.chat-input-notification-action-button');

		update('Warning', false, 'attempt-1');
		const first = button();
		first?.focus();

		update('Warning', true, 'attempt-2');
		const whileDisabled = {
			sameButton: button() === first,
			focused: document.activeElement === first,
			ariaDisabled: first?.getAttribute('aria-disabled'),
		};
		first?.click();

		update('Warning', false, 'attempt-3');
		const afterReenable = {
			sameButton: button() === first,
			focused: document.activeElement === first,
			ariaDisabled: first?.getAttribute('aria-disabled'),
		};
		first?.click();

		// A new message on a non-progress notification rebuilds the controls.
		update('Updated warning', false, 'attempt-4');

		assert.deepStrictEqual({
			whileDisabled,
			afterReenable,
			executed: commandService.executed,
			rebuiltForNewMessage: button() !== first,
		}, {
			whileDisabled: { sameButton: true, focused: true, ariaDisabled: 'true' },
			afterReenable: { sameButton: true, focused: true, ariaDisabled: 'false' },
			executed: [{ id: 'test.recheck', args: ['attempt-3'] }],
			rebuiltForNewMessage: true,
		});
	});

	test('a message that changes every second, such as a countdown, shows on screen while the accessible name keeps its ariaMessage', () => {
		const { notificationService, widget } = createWidget();
		const container = dom.append(document.body, dom.$('.monaco-workbench'));
		store.add(toDisposable(() => container.remove()));
		container.appendChild(widget.domNode);
		const report = (message: string, ariaMessage: string, percent: number) => showNotification(notificationService, {
			id: 'loading',
			message,
			ariaMessage,
			progress: { percent },
			announcementKey: 'loading',
			actions: [{ kind: ChatInputNotificationActionKind.Command, label: 'Cancel', commandId: 'test.cancel', keepOpen: true }],
		});
		const read = () => ({
			title: widget.domNode.querySelector('.chat-input-notification-title')?.textContent,
			region: widget.domNode.getAttribute('aria-label'),
			button: widget.domNode.querySelector<HTMLElement>('.chat-input-notification-action-button')?.ariaLabel,
			bar: widget.domNode.querySelector('[role="progressbar"]')?.getAttribute('aria-label'),
		});
		report('Loading Example Flash, about 5 s remaining', 'Loading Example Flash, about 5 s remaining', 85);
		const first = read();
		report('Loading Example Flash, about 4 s remaining', 'Loading Example Flash, about 5 s remaining', 86);
		assert.deepStrictEqual({ first, next: read(), announced: notificationService.announced.filter(entry => entry.notification).map(entry => entry.notification?.ariaMessage) }, {
			first: { title: 'Loading Example Flash, about 5 s remaining', region: 'Loading Example Flash, about 5 s remaining', button: 'Loading Example Flash, about 5 s remaining Cancel', bar: 'Loading Example Flash, about 5 s remaining' },
			next: { title: 'Loading Example Flash, about 4 s remaining', region: 'Loading Example Flash, about 5 s remaining', button: 'Loading Example Flash, about 5 s remaining Cancel', bar: 'Loading Example Flash, about 5 s remaining' },
			announced: ['Loading Example Flash, about 5 s remaining'],
		});
	});

	test('a busy notification shows the in-progress indicator of an active session, kept through updates in place and following reduced motion; the severity icon returns once it is done', () => {
		const onDidChangeReducedMotion = store.add(new Emitter<void>());
		let reducedMotion = false;
		const accessibilityService = new class extends TestAccessibilityService {
			override onDidChangeReducedMotion = onDidChangeReducedMotion.event;
			override isMotionReduced(): boolean { return reducedMotion; }
		}();
		const { notificationService, widget } = createWidget({ accessibilityService });
		const spinner = () => widget.domNode.querySelector('.chat-input-notification-icon .monaco-pixel-spinner');
		const icon = () => {
			const element = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-icon');
			return element && { busy: element.classList.contains('busy'), spinner: !!spinner(), codicon: element.querySelector('.codicon')?.className };
		};
		const report = (percent: number | undefined) => showNotification(notificationService, { id: 'load', message: 'Loading', progress: { percent }, busy: true, announcementKey: 'loading', actions: [] });

		report(undefined);
		const running = icon();
		const first = spinner();
		report(40);
		const updated = { ...icon(), sameSpinner: spinner() === first };
		reducedMotion = true;
		onDidChangeReducedMotion.fire();
		const reduced = icon();
		showNotification(notificationService, { id: 'load', message: 'Loaded', actions: [] });
		assert.deepStrictEqual({ running, updated, reduced, done: icon() }, {
			running: { busy: true, spinner: true, codicon: undefined },
			updated: { busy: true, spinner: true, codicon: undefined, sameSpinner: true },
			reduced: { busy: true, spinner: false, codicon: `codicon codicon-${Codicon.sessionInProgress.id}` },
			done: { busy: false, spinner: false, codicon: `codicon codicon-${Codicon.info.id}` },
		});
	});

	test('changes to notifications that stay hidden keep the visible notice\'s controls and focus', () => {
		const notificationService = createNotificationService();
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(IChatInputNotificationService, notificationService);
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		const container = dom.append(document.body, dom.$('.monaco-workbench'));
		store.add(toDisposable(() => container.remove()));
		const widget = store.add(instantiationService.createInstance(ChatInputNotificationWidget, undefined));
		container.appendChild(widget.domNode);
		notificationService.setNotification({
			id: 'sandbox-warning',
			severity: ChatInputNotificationSeverity.Warning,
			message: 'Sandboxing is unavailable',
			description: 'Commands run without a sandbox.',
			actions: [{ kind: ChatInputNotificationActionKind.Command, label: 'Learn More', commandId: 'test.learnMore' }],
			dismissible: true,
			autoDismissOnMessage: false,
		});
		const button = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-action-button');
		button?.focus();
		for (const percent of [1, 2, 3]) {
			notificationService.setNotification({ id: 'download', severity: ChatInputNotificationSeverity.Info, message: `Downloading: ${percent}%`, description: undefined, actions: [], progress: { percent }, dismissible: true, autoDismissOnMessage: false }, { inPlace: true });
		}
		assert.deepStrictEqual({
			title: widget.domNode.querySelector('.chat-input-notification-title')?.textContent,
			sameButton: widget.domNode.querySelector('.chat-input-notification-action-button') === button,
			focused: !!button && document.activeElement === button,
		}, { title: 'Sandboxing is unavailable', sameButton: true, focused: true });
	});

	test('bounds tall notification descriptions and makes overflowing descriptions keyboard-scrollable', async () => {
		const notificationService = createNotificationService();
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(IChatInputNotificationService, notificationService);
		const widget = store.add(instantiationService.createInstance(ChatInputNotificationWidget, undefined));
		const host = document.createElement('div');
		host.style.width = '240px';
		document.body.appendChild(host);
		store.add(toDisposable(() => host.remove()));
		widget.attachTo(host);

		notificationService.setNotification({
			id: 'short-description',
			severity: ChatInputNotificationSeverity.Info,
			message: 'Short notice',
			description: 'Fits on one line.',
			actions: [],
			dismissible: true,
			autoDismissOnMessage: false,
		});
		const shortDescription = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-description');
		assert.ok(shortDescription);
		const shortTabIndex = shortDescription.getAttribute('tabindex');

		notificationService.setNotification({
			id: 'long-description',
			severity: ChatInputNotificationSeverity.Warning,
			message: 'Long notice',
			description: Array.from({ length: 40 }, (_, i) => `Diagnostic entry ${i + 1} with remediation text.`).join(' '),
			actions: [],
			dismissible: true,
			autoDismissOnMessage: false,
		});
		const longDescription = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-description');
		assert.ok(longDescription);
		await new Promise<void>(resolve => dom.getWindow(longDescription).requestAnimationFrame(() => resolve()));
		const style = dom.getWindow(longDescription).getComputedStyle(longDescription);

		assert.deepStrictEqual({
			shortTabIndex,
			overflowY: style.overflowY,
			bounded: longDescription.clientHeight > 0 && longDescription.clientHeight <= 110,
			overflows: longDescription.scrollHeight > longDescription.clientHeight,
			longTabIndex: longDescription.getAttribute('tabindex'),
		}, {
			shortTabIndex: null,
			overflowY: 'auto',
			bounded: true,
			overflows: true,
			longTabIndex: '0',
		});
	});
});

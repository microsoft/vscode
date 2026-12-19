/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType, ModifierKeyEmitter } from '../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { ActionViewItem, BaseActionViewItem, IActionViewItemOptions } from '../../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Action, IAction } from '../../../../../../base/common/actions.js';
import { coalesce } from '../../../../../../base/common/arrays.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../../base/common/keyCodes.js';
import { Disposable, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { IActionViewItemService } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { ActionWidgetDropdownActionViewItem } from '../../../../../../platform/actions/browser/actionWidgetDropdownActionViewItem.js';
import { IMenu, IMenuService, MenuId, MenuItemAction, SubmenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IActionWidgetDropdownAction } from '../../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { IChatSideChatService } from '../../../common/chatSideChatService.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { IChatWidgetService } from '../../chat.js';
import { ChatSubmitAction, type IChatExecuteActionContext } from '../../actions/chatExecuteActions.js';
import { ChatAskInSideChatAction, ChatQueueMessageAction, ChatRemovePendingRequestAction, ChatSteerWithMessageAction, type IChatRemovePendingRequestContext } from '../../actions/chatQueueActions.js';

interface IChatQueuePickerActionItemOptions extends IActionViewItemOptions {
	readonly primaryAction?: ActionViewItem;
}

/** Shared Send and queue/steer split button with an action-widget dropdown. */
export class ChatQueuePickerActionItem extends BaseActionViewItem {

	private readonly _primaryActionAction: Action | undefined;
	private readonly _primaryAction: ActionViewItem;
	private readonly _dropdown: BaseActionViewItem;
	private _altKeyPressed = false;
	private readonly _secondaryExecuteMenu: IMenu;
	private _executeContext: IChatExecuteActionContext | undefined;

	constructor(
		action: IAction,
		options: IChatQueuePickerActionItemOptions,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IActionWidgetService actionWidgetService: IActionWidgetService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IChatSideChatService private readonly chatSideChatService: IChatSideChatService,
		@IMenuService menuService: IMenuService,
	) {
		super(undefined, action);
		this._secondaryExecuteMenu = this._register(menuService.createMenu(MenuId.ChatExecuteSecondary, contextKeyService));

		if (options.primaryAction) {
			this._primaryAction = this._register(options.primaryAction);
		} else {
			const isSteerDefault = this._isSteerDefault();
			const primaryAction = this._primaryActionAction = this._register(new Action(
				'chat.queuePickerPrimary',
				isSteerDefault ? localize('chat.steerWithMessage', "Steer with Message") : localize('chat.queueMessage', "Add to Queue"),
				ThemeIcon.asClassName(isSteerDefault ? Codicon.newLine : Codicon.add),
				!!this.contextKeyService.getContextKeyValue(ChatContextKeys.inputHasText.key),
				() => this._runDefaultAction()
			));
			this._primaryAction = this._register(new ActionViewItem(undefined, primaryAction, { icon: true, label: false }));
			this._register(this.contextKeyService.onDidChangeContext(() => {
				primaryAction.enabled = !!this.contextKeyService.getContextKeyValue(ChatContextKeys.inputHasText.key);
			}));
		}

		const dropdownAction = this._register(new Action('chat.queuePickerDropdown', options.primaryAction
			? localize('chat.sendOptions', "More Send Options")
			: localize('chat.queuePicker.moreActions', "More Actions...")));
		this._dropdown = this._register(new ChevronActionWidgetDropdown(
			dropdownAction,
			{
				actionProvider: { getActions: () => this._getDropdownActions() },
				showItemKeybindings: true,
			},
			actionWidgetService,
			this.keybindingService,
			this.contextKeyService,
			telemetryService,
		));

		// React to config changes
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ChatConfiguration.RequestQueueingDefaultAction)) {
				this._updatePrimaryAction();
			}
		}));

		// Toggle icon when Alt key is pressed/released
		this._register(ModifierKeyEmitter.getInstance().event(status => {
			if (this._altKeyPressed !== status.altKey) {
				this._altKeyPressed = status.altKey;
				this._updatePrimaryAction();
			}
		}));
	}

	private _isSteerDefault(): boolean {
		return this.configurationService.getValue<string>(ChatConfiguration.RequestQueueingDefaultAction) === 'steer';
	}

	private _isEffectiveSteer(): boolean {
		const isSteerDefault = this._isSteerDefault();
		return this._altKeyPressed ? !isSteerDefault : isSteerDefault;
	}

	private _updatePrimaryAction(): void {
		if (!this._primaryActionAction) {
			return;
		}
		const isSteer = this._isEffectiveSteer();
		this._primaryActionAction.label = isSteer
			? localize('chat.steerWithMessage', "Steer with Message")
			: localize('chat.queueMessage', "Add to Queue");
		this._primaryActionAction.class = ThemeIcon.asClassName(isSteer ? Codicon.newLine : Codicon.add);
	}

	private _runDefaultAction(): void {
		const actionId = this._isEffectiveSteer()
			? ChatSteerWithMessageAction.ID
			: ChatQueueMessageAction.ID;
		this.commandService.executeCommand(actionId);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('monaco-dropdown-with-default');
		container.classList.toggle('chat-send-button', !this._primaryActionAction);
		this.updateEnabled();

		// Primary action button
		const primaryContainer = $('.action-container');
		this._primaryAction.render(append(container, primaryContainer));
		this._register(addDisposableListener(primaryContainer, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.RightArrow)) {
				this._primaryAction.blur();
				this._dropdown.focus();
				event.stopPropagation();
			}
		}));

		// Dropdown arrow button
		const dropdownContainer = $('.dropdown-action-container');
		this._dropdown.render(append(container, dropdownContainer));
		this._register(addDisposableListener(dropdownContainer, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.LeftArrow)) {
				this._dropdown.setFocusable(false);
				this._primaryAction.focus();
				event.stopPropagation();
			}
		}));
	}

	override focus(fromRight?: boolean): void {
		if (fromRight) {
			this._dropdown.focus();
		} else {
			this._primaryAction.focus();
		}
	}

	protected override updateEnabled(): void {
		this.element?.classList.toggle('disabled', !this.action.enabled);
		if (!this._primaryActionAction) {
			this._dropdown.action.enabled = this.action.enabled;
		}
	}

	override blur(): void {
		this._primaryAction.blur();
		this._dropdown.blur();
	}

	override setFocusable(focusable: boolean): void {
		this._primaryAction.setFocusable(focusable);
		this._dropdown.setFocusable(focusable);
	}

	override setActionContext(context: IChatExecuteActionContext | undefined): void {
		super.setActionContext(context);
		this._primaryAction.setActionContext(context);
		this._executeContext = context;
	}

	private _getDropdownActions(): IActionWidgetDropdownAction[] {
		const secondaryActions = this._secondaryExecuteMenu.getActions({ shouldForwardArgs: true }).flatMap(([, actions]) => actions).map(action => ({
			id: action.id, label: action.label, tooltip: action.tooltip, enabled: action.enabled,
			class: action.class, checked: action.checked,
			icon: action instanceof MenuItemAction && ThemeIcon.isThemeIcon(action.item.icon) ? action.item.icon : undefined,
			run: () => action.run(this._executeContext),
		}));
		if (!this._primaryActionAction) {
			return secondaryActions;
		}
		const isSteerDefault = this._isSteerDefault();

		// Resolve display keybindings against an overlay context that simulates the chat input
		// being focused with a request in progress. The injected `contextKeyService` may be the
		// chat widget's outer scope (which has `requestInProgress` but lacks `inChatInput`) or
		// even the global scope; either way, the queue/steer keybindings' `when` clauses would
		// not match and the resolver would fall back to the last-registered binding for each
		// command, producing labels that contradict actual behavior. Overlaying the scope keys
		// the bindings expect ensures we look up the binding that would actually fire.
		// Other context keys (e.g. `editingRequestType`, `config.chat.requestQueuing.defaultAction`)
		// are read from the parent context, so user customizations and scoped overrides like
		// editing a queued/steer request are still respected.
		const lookupContext = this.contextKeyService.createOverlay([
			[ChatContextKeys.inputHasText.key, true],
			[ChatContextKeys.inChatInput.key, true],
			[ChatContextKeys.requestInProgress.key, true],
		]);
		const queueKeybinding = this.keybindingService.lookupKeybinding(ChatQueueMessageAction.ID, lookupContext, true);
		const steerKeybinding = this.keybindingService.lookupKeybinding(ChatSteerWithMessageAction.ID, lookupContext, true);

		const queueAction: IActionWidgetDropdownAction = {
			id: ChatQueueMessageAction.ID,
			label: localize('chat.queueMessage', "Add to Queue"),
			tooltip: '',
			enabled: this._primaryActionAction.enabled,
			checked: !isSteerDefault,
			icon: Codicon.add,
			class: undefined,
			keybinding: queueKeybinding,
			hover: {
				content: localize('chat.queueMessage.hover', "Queue this message to send after the current request completes. The current response will finish uninterrupted before the queued message is sent."),
			},
			run: () => {
				this.commandService.executeCommand(ChatQueueMessageAction.ID);
			}
		};

		const steerAction: IActionWidgetDropdownAction = {
			id: ChatSteerWithMessageAction.ID,
			label: localize('chat.steerWithMessage', "Steer with Message"),
			tooltip: '',
			enabled: this._primaryActionAction.enabled,
			checked: isSteerDefault,
			icon: Codicon.newLine,
			class: undefined,
			keybinding: steerKeybinding,
			hover: {
				content: localize('chat.steerWithMessage.hover', "Send this message at the next opportunity, signaling the current request to yield. The current response will stop and the new message will be sent immediately."),
			},
			run: () => {
				this.commandService.executeCommand(ChatSteerWithMessageAction.ID);
			}
		};

		// The dropdown stays available for an edited queued or steering message whose content was cleared, so that
		// the message can be removed. Nothing can be sent from there.
		const removeAction = this._getRemoveFromQueueAction();
		const canSend = !removeAction || this._primaryActionAction.enabled || !!this.contextKeyService.getContextKeyValue(ChatContextKeys.inputHasSendableContent.key);

		const sendAction: IActionWidgetDropdownAction = {
			id: '_' + ChatSubmitAction.ID, // _ to avoid showing a keybinding which is not valid in this context
			label: localize('chat.sendImmediately', "Stop and Send"),
			tooltip: '',
			enabled: canSend,
			icon: Codicon.arrowRight,
			class: undefined,
			hover: {
				content: localize('chat.sendImmediately.hover', "Cancel the current request and send this message immediately."),
			},
			run: () => {
				this.commandService.executeCommand(ChatSubmitAction.ID, { acceptInputOptions: { cancelCurrentRequest: true } } satisfies IChatExecuteActionContext);
			}
		};

		const askInSideChatAction: IActionWidgetDropdownAction | undefined = this._canAskInSideChat() ? {
			id: ChatAskInSideChatAction.ID,
			label: localize('chat.askInSideChat', "Ask in Side Chat"),
			tooltip: '',
			enabled: this._primaryActionAction.enabled,
			icon: Codicon.commentDiscussion,
			class: undefined,
			hover: {
				content: localize('chat.askInSideChat.hover', "Ask this question in a side chat. The current response continues uninterrupted and the question is answered alongside it, without being added to this conversation."),
			},
			run: () => {
				this.commandService.executeCommand(ChatAskInSideChatAction.ID);
			}
		} : undefined;

		return [
			...coalesce([sendAction, queueAction, steerAction, askInSideChatAction]),
			...secondaryActions,
			...coalesce([removeAction]),
		];
	}

	/**
	 * Offered while the widget of this toolbar edits a queued or steering request.
	 * The request is the one edited when the dropdown opened: the entry does nothing
	 * once that edit ended or the request left the queue, for example because it was sent.
	 */
	private _getRemoveFromQueueAction(): IActionWidgetDropdownAction | undefined {
		const widget = this._executeContext?.widget;
		const editing = widget?.viewModel?.editing;
		if (!widget || !editing || editing.pendingKind === undefined) {
			return undefined;
		}
		const pendingRequestId = editing.id;
		return {
			id: ChatRemovePendingRequestAction.ID,
			label: localize('chat.removePendingRequest', "Remove from Queue"),
			tooltip: '',
			enabled: true,
			icon: Codicon.close,
			class: undefined,
			hover: {
				content: localize('chat.removePendingRequest.hover', "Remove this message from the queue without sending it."),
			},
			run: () => {
				const viewModel = widget.viewModel;
				if (viewModel?.editing?.id !== pendingRequestId || !viewModel.model.getPendingRequests().some(pending => pending.request.id === pendingRequestId)) {
					return;
				}
				// The removed request has nothing left to edit: this also returns focus to the widget's input.
				widget.finishedEditing();
				this.commandService.executeCommand(ChatRemovePendingRequestAction.ID, { sessionResource: viewModel.sessionResource, pendingRequestId } satisfies IChatRemovePendingRequestContext);
			}
		};
	}

	/**
	 * Side chats are provided by the layer hosting the conversation, so the entry
	 * is offered only once a provider reports the current conversation can branch one.
	 */
	private _canAskInSideChat(): boolean {
		const sessionResource = this.chatWidgetService.lastFocusedWidget?.viewModel?.model.sessionResource;
		return !!sessionResource && this.chatSideChatService.canAskInSideChat(sessionResource);
	}
}

/**
 * {@link ActionWidgetDropdownActionViewItem} that renders a chevron-down icon
 * as its label, used as the dropdown arrow in the split button.
 */
class ChevronActionWidgetDropdown extends ActionWidgetDropdownActionViewItem {
	protected override renderLabel(element: HTMLElement): IDisposable | null {
		element.classList.add('codicon', 'codicon-chevron-down');
		return null;
	}

	protected override updateEnabled(): void {
		super.updateEnabled();
		this.element?.setAttribute('aria-disabled', String(!this.action.enabled));
	}
}


/**
 * Workbench contribution that registers a custom action view item for the
 * queue/steer picker in the execute toolbar. This replaces the default split
 * button with a custom dropdown similar to the model switcher.
 */
export class ChatQueuePickerRendering extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'chat.queuePickerRendering';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
	) {
		super();
		this._register(actionViewItemService.register(MenuId.ChatExecute, MenuId.ChatExecuteQueue, (action, options, instantiationService) => {
			if (!(action instanceof SubmenuItemAction)) {
				return undefined;
			}
			return instantiationService.createInstance(ChatQueuePickerActionItem, action, options);
		}));
	}
}

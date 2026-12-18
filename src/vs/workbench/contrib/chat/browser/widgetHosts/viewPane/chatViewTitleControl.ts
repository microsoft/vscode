/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatViewTitleControl.css';
import { addDisposableListener, DisposableResizeObserver, EventType, getWindow, h } from '../../../../../../base/browser/dom.js';
import { renderAsPlaintext } from '../../../../../../base/browser/markdownRenderer.js';
import { Gesture, EventType as TouchEventType } from '../../../../../../base/browser/touch.js';
import { cancelOnDispose } from '../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { MarshalledId } from '../../../../../../base/common/marshallingIds.js';
import { derived, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { Action2, MenuId, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IChatViewTitleActionContext } from '../../../common/actions/chatActions.js';
import { IChatModel } from '../../../common/model/chatModel.js';
import { ActionViewItem, IActionViewItemOptions } from '../../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { IAction } from '../../../../../../base/common/actions.js';
import { AgentSessionsPicker } from '../../agentSessions/agentSessionsPicker.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { getChatSessionType } from '../../../common/model/chatUri.js';
import { ChatResponseStats } from '../../../common/constants.js';
import { getAgentSessionProvider, getAgentSessionProviderName } from '../../agentSessions/agentSessions.js';
import { ChatLiveResponseStats } from '../../widget/chatLiveResponseStats.js';

export interface IChatViewTitleDelegate {
	focusChat(): void;
	getInputUri(): URI | undefined;
}

export class ChatViewTitleControl extends Disposable {

	private static readonly DEFAULT_TITLE = localize('chat', "Chat");
	private static readonly PICK_AGENT_SESSION_ACTION_ID = 'workbench.action.chat.pickAgentSession';

	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	readonly onDidChangeHeight = this._onDidChangeHeight.event;

	private title: string | undefined = undefined;
	private harnessLabel: string | undefined;

	private titleContainer: HTMLElement | undefined;
	private titleLabel = this._register(new MutableDisposable<ChatViewTitleLabel>());
	private readonly sessionPickerDisposables = this._register(new DisposableStore());

	private readonly model = observableValue<IChatModel | undefined>(this, undefined);
	private modelDisposables = this._register(new MutableDisposable());

	private navigationToolbar?: MenuWorkbenchToolBar;
	private actionsToolbar?: MenuWorkbenchToolBar;

	private lastKnownHeight = 0;

	constructor(
		private readonly container: HTMLElement,
		private readonly delegate: IChatViewTitleDelegate,
		resizeObserverCtor: typeof ResizeObserver | undefined,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChatSessionsService private readonly chatSessionsService: IChatSessionsService,
	) {
		super();

		this.render(this.container);
		// Avoid forcing layout; ResizeObserver reports the final size before paint and triggers relayout.
		const resizeObserver = this._register(new DisposableResizeObserver('ChatViewTitleControl.height', entries => {
			const entry = entries.find(entry => entry.target === this.titleContainer);
			if (!entry) {
				return;
			}
			const height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
			if (height !== this.lastKnownHeight) {
				this.lastKnownHeight = height;
				this._onDidChangeHeight.fire();
			}
		}, getWindow(this.titleContainer!), { resizeObserverCtor }));
		this._register(resizeObserver.observe(this.titleContainer!, { box: 'border-box' }));

		this.registerActions();
	}

	private registerActions(): void {
		const that = this;

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: ChatViewTitleControl.PICK_AGENT_SESSION_ACTION_ID,
					title: localize('chat.pickAgentSession', "Pick Agent Session"),
					f1: false,
					menu: [{
						id: MenuId.ChatViewSessionTitleNavigationToolbar,
						group: 'navigation',
						order: 2
					}]
				});
			}

			async run(accessor: ServicesAccessor): Promise<void> {
				const instantiationService = accessor.get(IInstantiationService);

				that.sessionPickerDisposables.clear();
				const agentSessionsPicker = instantiationService.createInstance(AgentSessionsPicker, that.titleLabel.value?.element, undefined);
				await agentSessionsPicker.pickAgentSession(cancelOnDispose(that.sessionPickerDisposables));
			}
		}));
	}

	private render(parent: HTMLElement): void {
		const elements = h('div.chat-view-title-container', [
			h('div.chat-view-title-inner', [
				h('div.chat-view-title-navigation-toolbar@navigationToolbar'),
				h('div.chat-view-title-actions-toolbar@actionsToolbar'),
			]),
		]);

		// Toolbar on the left
		this.navigationToolbar = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, elements.navigationToolbar, MenuId.ChatViewSessionTitleNavigationToolbar, {
			actionViewItemProvider: (action: IAction) => {
				if (action.id === ChatViewTitleControl.PICK_AGENT_SESSION_ACTION_ID) {
					this.titleLabel.value = new ChatViewTitleLabel(action);
					this.titleLabel.value.updateTitle(this.title ?? ChatViewTitleControl.DEFAULT_TITLE, this.harnessLabel);

					return this.titleLabel.value;
				}

				return undefined;
			},
			hiddenItemStrategy: HiddenItemStrategy.NoHide,
			menuOptions: { shouldForwardArgs: true }
		}));

		// Actions toolbar on the right
		this.actionsToolbar = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, elements.actionsToolbar, MenuId.ChatViewSessionTitleToolbar, {
			menuOptions: { shouldForwardArgs: true },
			hiddenItemStrategy: HiddenItemStrategy.NoHide
		}));

		// The running response's stats, right after the title
		const lastResponse = derived(this, reader => this.model.read(reader)?.lastRequestObs.read(reader)?.response);
		const liveResponseStats = this._register(this.instantiationService.createInstance(ChatLiveResponseStats, ChatResponseStats.Title, lastResponse));
		elements.actionsToolbar.before(liveResponseStats.element);

		// Title controls
		this.titleContainer = elements.root;
		this._register(Gesture.addTarget(this.titleContainer));
		for (const eventType of [TouchEventType.Tap, EventType.CLICK]) {
			this._register(addDisposableListener(this.titleContainer, eventType, () => {
				this.delegate.focusChat();
			}));
		}

		parent.appendChild(this.titleContainer);
	}

	update(model: IChatModel | undefined): void {
		this.model.set(model, undefined);

		this.modelDisposables.value = model?.onDidChange(e => {
			if (e.kind === 'setCustomTitle' || e.kind === 'addRequest') {
				this.doUpdate();
			}
		});

		this.doUpdate();
	}

	private doUpdate(): void {
		const model = this.model.get();
		const markdownTitle = new MarkdownString(model?.title ?? '');
		this.title = renderAsPlaintext(markdownTitle);
		this.harnessLabel = this.getHarnessLabel();

		this.updateTitle(this.title ?? ChatViewTitleControl.DEFAULT_TITLE, this.harnessLabel);

		const context = model && {
			$mid: MarshalledId.ChatViewContext,
			sessionResource: model.sessionResource,
			inputUri: this.delegate.getInputUri(),
		} satisfies IChatViewTitleActionContext;

		if (this.navigationToolbar) {
			this.navigationToolbar.context = context;
		}

		if (this.actionsToolbar) {
			this.actionsToolbar.context = context;
		}
	}

	private getHarnessLabel(): string | undefined {
		const model = this.model.get();
		if (!model) {
			return undefined;
		}

		const sessionType = getChatSessionType(model.sessionResource);
		const contribution = this.chatSessionsService.getChatSessionContribution(sessionType);
		if (contribution) {
			return contribution.displayName;
		}

		const builtInProvider = getAgentSessionProvider(sessionType);
		return builtInProvider ? getAgentSessionProviderName(builtInProvider) : undefined;
	}

	private updateTitle(title: string, harnessLabel: string | undefined): void {
		if (!this.titleContainer) {
			return;
		}

		const visible = this.shouldRender();
		if (!visible) {
			this.sessionPickerDisposables.clear();
		}
		this.titleContainer.classList.toggle('visible', visible);
		this.titleLabel.value?.updateTitle(title, harnessLabel);
	}

	private shouldRender(): boolean {
		return !!this.model.get()?.title; // we need a chat showing and not being empty
	}

	getHeight(): number {
		return this.lastKnownHeight;
	}
}

class ChatViewTitleLabel extends ActionViewItem {

	private title: string | undefined;
	private harnessLabel: string | undefined;

	private titleLabel: HTMLSpanElement | undefined = undefined;
	private harnessLabelElement: HTMLSpanElement | undefined;
	private separatorElement: HTMLSpanElement | undefined;

	constructor(action: IAction, options?: IActionViewItemOptions) {
		super(null, action, { ...options, icon: false, label: true });
	}

	override render(container: HTMLElement): void {
		super.render(container);

		container.classList.add('chat-view-title-action-item');
		this.label?.classList.add('chat-view-title-label-container');

		this.harnessLabelElement = this.label?.appendChild(h('span.chat-view-title-harness').root);
		this.separatorElement = this.label?.appendChild(h('span.chat-view-title-separator', { 'aria-hidden': 'true' }).root);
		if (this.separatorElement) {
			this.separatorElement.textContent = '·';
		}
		this.titleLabel = this.label?.appendChild(h('span.chat-view-title-label').root);

		this.updateLabel();
	}

	updateTitle(title: string, harnessLabel: string | undefined): void {
		this.title = title;
		this.harnessLabel = harnessLabel;

		this.updateLabel();
	}

	protected override updateLabel(): void {
		if (!this.titleLabel || !this.harnessLabelElement || !this.separatorElement) {
			return;
		}

		this.harnessLabelElement.textContent = this.harnessLabel ?? '';
		this.harnessLabelElement.hidden = !this.harnessLabel;
		this.separatorElement.hidden = !this.harnessLabel || !this.title;

		if (this.title) {
			this.titleLabel.textContent = this.title;
		} else {
			this.titleLabel.textContent = '';
		}
	}
}

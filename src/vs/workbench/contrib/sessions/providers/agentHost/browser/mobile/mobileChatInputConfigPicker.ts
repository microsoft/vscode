/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Gesture, EventType as TouchEventType } from '../../../../../../../base/browser/touch.js';
import { BaseActionViewItem } from '../../../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../../../../../base/common/lifecycle.js';
import { autorun, IObservable, observableSignalFromEvent } from '../../../../../../../base/common/observable.js';
import { localize, localize2 } from '../../../../../../../nls.js';
import { IActionViewItemService } from '../../../../../../../platform/actions/browser/actionViewItemService.js';
import { Action2 } from '../../../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { SessionConfigKey } from '../../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { ITelemetryService } from '../../../../../../../platform/telemetry/common/telemetry.js';
import { IUriIdentityService } from '../../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchContribution } from '../../../../../../common/contributions.js';
import { ChatContextKeys } from '../../../../../chat/common/actions/chatContextKeys.js';
import { type ILanguageModelChatMetadataAndIdentifier } from '../../../../../chat/common/languageModels.js';
import { IChatPhoneInputPresenter } from '../../../../../chat/browser/widget/input/chatPhoneInputPresenter.js';
import { renderModelChipChevron } from '../../../../../chat/browser/widget/input/chatInputPickerActionItem.js';
import { getModelProviderIcon } from '../../../../../chat/browser/widget/input/modelPicker/modelProviderIcons.js';
import { ChatPetAchievementIds, didExplicitlySwitchChatPetModel } from '../../../../../chat/browser/chatPetAchievements.js';
import { IChatPetService } from '../../../../../chat/browser/chatPetService.js';
import { Menus } from '../../../../browser/menus.js';
import { SessionUsesCombinedConfigPickerContext, IsPhoneLayoutContext } from '../../../../common/contextkeys.js';
import { type IAgentHostSessionsProvider, isAgentHostProvider } from '../../../../common/agentHostSessionsProvider.js';
import { IChat, ISession } from '../../../../../../services/sessions/common/session.js';
import { ISessionsProvidersService } from '../../../../browser/sessionsProvidersService.js';
import { IFocusedSessionHostService, ISessionChatSource, ISessionHost } from '../../../../../../services/sessions/browser/sessionHost.js';
import { getModePickerState } from '../agentHostModePickerState.js';
import { getAgentHostModeIcon } from '../agentHostModeIcon.js';
import { INewChatModelPickerService } from '../../../../browser/chat/newChatModelPicker.js';
import { ISessionModelSelection } from '../../../../browser/chat/sessionModelSelection.js';
import { isAcpAgentHostSessionType } from '../../../../../../../platform/agentHost/common/agentHostSessionType.js';
import { ACP_TELEMETRY_PROVIDER } from '../../../../../../../platform/agentHost/common/agentHostTelemetryProvider.js';
import { getAgentHostProviderForTelemetry, IChatSessionsService } from '../../../../../chat/common/chatSessionsService.js';
import { reportNewChatPickerClosed } from '../../../../browser/newChatPickerTelemetry.js';
import { createChatPhoneInputSessionContext, createChatPhoneInputTarget, matchesChatPhoneInputTarget } from '../../../../browser/chatPhoneInputContext.js';

const MOBILE_CHAT_INPUT_CONFIG_PICKER_ID = 'sessions.agentHost.mobileChatInputConfigPicker';

interface IMobileConfigContext {
	readonly provider: IAgentHostSessionsProvider;
	readonly session: ISession;
	readonly chat: IChat;
	readonly modeKey: string | undefined;
	readonly modeItems: readonly { value: string; label: string; description?: string }[];
	readonly currentMode: string | undefined;
	readonly modelItems: readonly ILanguageModelChatMetadataAndIdentifier[];
	readonly currentModelId: string | undefined;
	readonly showAutoModel: boolean;
}

/**
 * Phone-only chat input config picker that combines the Mode and Model
 * pickers into one compact button that opens a unified bottom sheet.
 *
 * Desktop renders Mode and Model as two separate pickers in the input
 * toolbar (see {@link AgentHostModePicker} and the sessions-core model
 * picker). On phone those two desktop pickers are
 * gated off via `when: IsPhoneLayoutContext.negate()` and this single
 * combined picker takes their slot — same data, different presentation,
 * matching the MOBILE.md core principle.
 *
 * The trigger label shows the current model name (e.g. "Auto") so the
 * user immediately sees the most relevant configuration; the mode is
 * surfaced as the button's leading icon when one is selected. Tapping
 * opens a sheet with two sections: Agent Mode (Interactive / Plan /
 * Autopilot when applicable) and Model (the model list filtered by the
 * active session's resource scheme).
 */
class MobileChatInputConfigPicker extends Disposable {

	private readonly _renderDisposables = this._register(new DisposableStore());
	private readonly _providerListeners = this._register(new DisposableMap<string>());
	private _containerElement: HTMLElement | undefined;
	private _slotElement: HTMLElement | undefined;
	private _triggerElement: HTMLElement | undefined;

	private readonly _session: IObservable<ISession | undefined>;
	private readonly _chat: IObservable<IChat | undefined>;

	constructor(
		source: ISessionChatSource,
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IChatPhoneInputPresenter private readonly _phonePresenter: IChatPhoneInputPresenter,
		@INewChatModelPickerService private readonly _newChatModelPickerService: INewChatModelPickerService,
		@ISessionModelSelection private readonly _selectionModel: ISessionModelSelection,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@IChatPetService private readonly _chatPetService: IChatPetService,
		@IChatSessionsService private readonly _chatSessionsService: IChatSessionsService,
	) {
		super();
		this._session = source.session;
		this._chat = source.chat;
		this._register(this._newChatModelPickerService.registerModelPicker({
			getDomNode: () => this._triggerElement,
			open: () => { void this.show(); },
			switchToModel: modelIdentifier => this._switchToModel(modelIdentifier),
		}));
		this._register(autorun(reader => {
			if (this._phonePresenter.supportsUnifiedConfiguration?.read(reader)) {
				reader.store.add(this._phonePresenter.registerSessionModelPicker({
					getSessionContext: () => createChatPhoneInputSessionContext(this._session.read(undefined), this._chat.read(undefined)),
					selectModel: identifier => this._switchToModel(identifier),
				}));
			}
		}));

		// Re-render the trigger whenever the active session, its config,
		// its model, or the available language models change. The
		// The input-scoped selection model owns model initialization even when
		// the desktop picker is gated off, so this surface only renders it.
		this._register(autorun(reader => {
			this._session.read(reader);
			this._chat.read(reader);
			this._selectionModel.state.read(reader);
			this._phonePresenter.enabled.read(reader);
			this._updateTrigger();
		}));
		this._register(this._sessionsProvidersService.onDidChangeProviders(e => {
			for (const provider of e.removed) {
				this._providerListeners.deleteAndDispose(provider.id);
			}
			this._watchProviders(e.added);
			this._updateTrigger();
		}));
		this._watchProviders(this._sessionsProvidersService.getProviders({ includeSessionBackends: true }));
	}

	/**
	 * Subscribe to each agent-host provider's `onDidChangeSessionConfig`
	 * so the button refreshes when the session's mode is mutated outside
	 * the sheet (e.g. by a setting reload, schema re-resolve, or
	 * another picker).
	 */
	private _watchProviders(providers: readonly { id: string }[]): void {
		for (const provider of providers) {
			if (this._providerListeners.has(provider.id)) {
				continue;
			}
			const resolved = this._sessionsProvidersService.getProvider(provider.id);
			if (!resolved || !isAgentHostProvider(resolved)) {
				continue;
			}
			this._providerListeners.set(provider.id, resolved.onDidChangeSessionConfig(() => this._updateTrigger()));
		}
	}

	render(container: HTMLElement): void {
		this._renderDisposables.clear();
		this._containerElement = container;

		const slot = dom.append(container, dom.$('.sessions-chat-picker-slot.sessions-chat-picker-slot-mobile-config'));
		this._renderDisposables.add({ dispose: () => slot.remove() });
		this._slotElement = slot;

		const trigger = dom.append(slot, dom.$('a.action-label'));
		trigger.tabIndex = 0;
		trigger.role = 'button';
		trigger.ariaHasPopup = 'dialog';
		trigger.ariaExpanded = 'false';
		this._triggerElement = trigger;

		this._renderDisposables.add(Gesture.addTarget(trigger));
		for (const eventType of [dom.EventType.CLICK, TouchEventType.Tap]) {
			this._renderDisposables.add(dom.addDisposableListener(trigger, eventType, e => {
				dom.EventHelper.stop(e, true);
				void this.show();
			}));
		}
		this._renderDisposables.add(dom.addDisposableListener(trigger, dom.EventType.KEY_DOWN, e => {
			if (e.key === 'Enter' || e.key === ' ') {
				dom.EventHelper.stop(e, true);
				void this.show();
			}
		}));

		this._updateTrigger();
	}

	private _getContext(): IMobileConfigContext | undefined {
		const session = this._session.get();
		const chat = this._chat.get();
		if (!session || !chat) {
			return undefined;
		}
		const provider = this._sessionsProvidersService.getProvider(session.providerId, session.sessionId);
		if (!provider || !isAgentHostProvider(provider)) {
			return undefined;
		}

		// Mode (optional — agent may not advertise a well-known schema)
		const config = provider.getSessionConfig(session.sessionId, chat.resource);
		const mode = getModePickerState(config);

		// Model
		const selectionState = this._selectionModel.state.get();
		const modelItems = selectionState.models;
		const currentModelId = selectionState.currentModel?.identifier;
		const showAutoModel = selectionState.options.showAutoModel;

		return { provider, session, chat, modeKey: mode?.key, modeItems: mode?.items ?? [], currentMode: mode?.current, modelItems, currentModelId, showAutoModel };
	}

	private _updateTrigger(): void {
		if (!this._slotElement || !this._triggerElement || !this._containerElement) {
			return;
		}

		const ctx = this._getContext();
		// Hide the button when there's nothing to pick (no mode AND no
		// models). In that state the toolbar is more compact rather than
		// showing a no-op trigger. Also collapse the wrapping
		// `.action-item` that `MenuWorkbenchToolBar` created — hiding
		// only the inner slot leaves the wrapper occupying its
		// `min-width` floor and produces a visible empty gap.
		if (!ctx || (ctx.modeItems.length === 0 && ctx.modelItems.length === 0 && ctx.showAutoModel)) {
			this._slotElement.style.display = 'none';
			this._containerElement.style.display = 'none';
			return;
		}
		this._slotElement.style.display = '';
		this._containerElement.style.display = '';

		dom.clearNode(this._triggerElement);

		// Leading icon: the current mode's icon if a mode is selected,
		// otherwise nothing.
		const modeIcon = ctx.modeKey === SessionConfigKey.Mode && ctx.currentMode ? getAgentHostModeIcon(ctx.currentMode) : undefined;
		const unified = this._phonePresenter.supportsUnifiedConfiguration?.get();
		this._triggerElement.classList.toggle('chat-phone-input-chip', !!unified);
		if (!unified && modeIcon) {
			dom.append(this._triggerElement, renderIcon(modeIcon));
		}

		// Label: the current model name (or "Auto" placeholder when no
		// model is available). Mode is surfaced via the icon, not
		// duplicated in the label, to keep the button compact.
		const currentModel = ctx.currentModelId
			? ctx.modelItems.find(m => m.identifier === ctx.currentModelId)
			: undefined;
		if (!unified && currentModel) {
			dom.append(this._triggerElement, renderIcon(getModelProviderIcon(currentModel)));
		}
		const labelText = currentModel?.metadata.name
			?? (ctx.showAutoModel
				? localize('mobileChatInputConfigPicker.autoLabel', "Auto")
				: localize('mobileChatInputConfigPicker.noModelsLabel', "No models available"));
		const labelSpan = dom.append(this._triggerElement, dom.$('span.chat-input-picker-label'));
		labelSpan.textContent = labelText;
		if (unified) {
			dom.append(this._triggerElement, renderModelChipChevron());
		}

		const ariaParts: string[] = [];
		if (ctx.currentMode) {
			const modeItem = ctx.modeItems.find(i => i.value === ctx.currentMode);
			if (modeItem) {
				ariaParts.push(modeItem.label);
			}
		}
		ariaParts.push(labelText);
		this._triggerElement.ariaLabel = localize(
			'mobileChatInputConfigPicker.triggerAriaLabel',
			"Pick Mode and Model, {0}",
			ariaParts.join(', '),
		);

		// Sheet's mode row writes through `setSessionConfigValue`, so
		// disable the button while a resolve is in flight.
		const isResolving = ctx.provider.isSessionConfigResolving(ctx.session.sessionId, ctx.chat.resource).get();
		this._slotElement.classList.toggle('resolving', isResolving);
		this._triggerElement.setAttribute('aria-disabled', isResolving ? 'true' : 'false');
	}

	private _switchToModel(modelIdentifier: string): boolean {
		const previousModelIdentifier = this._selectionModel.state.get().currentModel?.identifier;
		const selected = this._selectionModel.selectModel(modelIdentifier);
		if (selected && didExplicitlySwitchChatPetModel(previousModelIdentifier, modelIdentifier)) {
			this._chatPetService.unlockAchievement(ChatPetAchievementIds.ModelSwitch);
		}
		return selected;
	}

	async show(anchor = this._triggerElement): Promise<void> {
		if (!anchor) {
			return;
		}
		// Sheet's mode row writes through `setSessionConfigValue`; the
		// button retains its tap target while visually disabled, so
		// guard explicitly.
		const ctx = this._getContext();
		if (ctx && ctx.provider.isSessionConfigResolving(ctx.session.sessionId, ctx.chat.resource).get()) {
			return;
		}
		// Delegate sheet construction to the shared phone presenter so
		// the new-session and opened-chat buttons render the exact
		// same Mode + Model rows. The presenter's agent-host branch
		// reads the active session's provider-owned config and models.
		const trigger = anchor;
		const beforeCtx = ctx;
		const target = createChatPhoneInputTarget(createChatPhoneInputSessionContext(beforeCtx?.session, beforeCtx?.chat), this._uriIdentityService);
		const beforeMode = beforeCtx?.currentMode;
		const beforeModeItem = beforeCtx?.modeItems.find(i => i.value === beforeMode);
		const beforeModelId = beforeCtx?.currentModelId;
		const beforeModel = beforeModelId ? beforeCtx?.modelItems.find(m => m.identifier === beforeModelId) : undefined;
		trigger.setAttribute('aria-expanded', 'true');
		try {
			await this._phonePresenter.showCombinedModeAndModelSheet(trigger, {
				kind: 'session',
				getSessionContext: () => createChatPhoneInputSessionContext(this._session.get(), this._chat.get()),
				selectModel: modelIdentifier => this._switchToModel(modelIdentifier),
			});
			const afterCtx = this._getContext();
			if (beforeCtx && afterCtx && matchesChatPhoneInputTarget(target, createChatPhoneInputSessionContext(afterCtx.session, afterCtx.chat), this._uriIdentityService)) {
				if (beforeCtx.modeItems.length > 0) {
					const afterMode = afterCtx.currentMode;
					const afterModeItem = afterCtx.modeItems.find(i => i.value === afterMode);
					reportNewChatPickerClosed(this._telemetryService, {
						id: 'NewChatMobileChatInputConfigPicker',
						name: 'NewChatMobileChatInputConfigPicker.mode',
						optionIdBefore: beforeMode,
						optionIdAfter: afterMode,
						optionLabelBefore: beforeModeItem?.label ?? beforeMode,
						optionLabelAfter: afterModeItem?.label ?? afterMode,
						isPII: true,
					});
				}
				if (beforeCtx.modelItems.length > 0) {
					const afterModelId = afterCtx.currentModelId;
					const afterModel = afterModelId ? afterCtx.modelItems.find(m => m.identifier === afterModelId) : undefined;
					reportNewChatPickerClosed(this._telemetryService, {
						id: 'NewChatMobileChatInputConfigPicker',
						name: 'NewChatMobileChatInputConfigPicker.model',
						optionIdBefore: beforeModelId,
						optionIdAfter: afterModelId,
						optionLabelBefore: beforeModel?.metadata.name,
						optionLabelAfter: afterModel?.metadata.name,
						// A configured peer supplies its own model ids and names, which can identify a private deployment.
						// A peer chat keeps its session's type, so the model's own agent decides as well.
						isPII: isAcpAgentHostSessionType(afterCtx.session.sessionType) || getAgentHostProviderForTelemetry(afterModel?.metadata.targetChatSessionType, this._chatSessionsService) === ACP_TELEMETRY_PROVIDER,
					});
				}
			}
		} finally {
			trigger.setAttribute('aria-expanded', 'false');
			trigger.focus();
		}
	}
}

/**
 * Action wrapper for the mobile chat-input config picker. Has no f1
 * surface and is gated on phone layout + an active agent-host session.
 * Order matches the existing desktop mode picker (0) so the button lands
 * in the same toolbar slot.
 */
export class MobileChatInputConfigPickerAction extends Action2 {
	constructor() {
		super({
			id: MOBILE_CHAT_INPUT_CONFIG_PICKER_ID,
			title: localize2('mobileChatInputConfigPicker', "Mode and Model"),
			f1: false,
			menu: [{
				id: Menus.AutomationsDialogInputToolbar,
				group: 'navigation',
				order: 0,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeys.inAutomationsDialog, SessionUsesCombinedConfigPickerContext, IsPhoneLayoutContext),
			}, {
				id: Menus.NewSessionChatInputToolbar,
				group: 'navigation',
				order: 0,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, SessionUsesCombinedConfigPickerContext, IsPhoneLayoutContext),
			}],
		});
	}
	override async run(): Promise<void> { }
}

/**
 * Workbench contribution that wires the {@link MobileChatInputConfigPicker}
 * into the new-session config toolbar. Registers an action view item
 * factory for the mobile-only command id; the action's `when` clause
 * (above) ensures the picker is only displayed on phone layouts. On
 * desktop, the existing mode and sessions-core model picker registrations
 * provide the toolbar items as before.
 */
export class MobileChatInputConfigPickerContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.mobileChatInputConfigPicker';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IFocusedSessionHostService focusedSessionHostService: IFocusedSessionHostService,
		@ISessionsProvidersService sessionsProvidersService: ISessionsProvidersService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();

		// The agent host owns the "combined config picker" decision: on phone
		// layouts it replaces the standalone mode + model pickers with a single
		// bottom sheet. Publish this as a neutral context key so the core model
		// picker can gate itself out without depending on agent-host identity.
		const usesCombinedPicker = SessionUsesCombinedConfigPickerContext.bindTo(contextKeyService);
		const providersChanged = observableSignalFromEvent(this, sessionsProvidersService.onDidChangeProviders);
		this._register(autorun(reader => {
			providersChanged.read(reader);
			const session = focusedSessionHostService.focusedHost.read(reader).session.read(reader);
			usesCombinedPicker.set(!!session && sessionsProvidersService.getProvider(session.providerId, session.sessionId)?.usesCombinedNewSessionConfigPicker === true);
		}));

		for (const menu of [Menus.AutomationsDialogInputToolbar, Menus.NewSessionChatInputToolbar]) {
			this._register(actionViewItemService.register(
				menu,
				MOBILE_CHAT_INPUT_CONFIG_PICKER_ID,
				(_action, _options, scopedInstantiationService) => {
					const host = scopedInstantiationService.invokeFunction(accessor => accessor.get(ISessionHost));
					const picker = scopedInstantiationService.createInstance(MobileChatInputConfigPicker, host);
					return new MobileChatInputConfigPickerActionViewItem(picker);
				},
			));
		}
	}
}

class MobileChatInputConfigPickerActionViewItem extends BaseActionViewItem {
	constructor(private readonly _picker: MobileChatInputConfigPicker) {
		super(undefined, { id: '', label: '', enabled: true, class: undefined, tooltip: '', run: () => { } });
	}

	override render(container: HTMLElement): void {
		this._picker.render(container);
		container.classList.add('chat-input-picker-item');
	}

	show(anchor: HTMLElement): void {
		void this._picker.show(anchor);
	}

	override dispose(): void {
		this._picker.dispose();
		super.dispose();
	}
}

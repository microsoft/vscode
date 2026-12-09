/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IActionWidgetService } from '../../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IActionListOptions } from '../../../../../../../platform/actionWidget/browser/actionList.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { ITelemetryService } from '../../../../../../../platform/telemetry/common/telemetry.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { IPreferencesService } from '../../../../../../services/preferences/common/preferences.js';
import { IChatWidgetService } from '../../../../../chat/browser/chat.js';
import { IChatPhoneInputPresenter } from '../../../../../chat/browser/widget/input/chatPhoneInputPresenter.js';
import { ChatPetAchievementIds, didExplicitlySwitchChatPetModel } from '../../../../../chat/browser/chatPetAchievements.js';
import { IChatPetService } from '../../../../../chat/browser/chatPetService.js';
import { ISessionsProvidersService } from '../../../../browser/sessionsProvidersService.js';
import { ISessionChatSource } from '../../../../../../services/sessions/browser/sessionHost.js';
import { AgentHostModePicker } from '../agentHostModePicker.js';
import { CHAT_PHONE_PICKER_OPENS_WHILE_RESOLVING_CLASS, createChatPhoneInputSessionContext } from '../../../../browser/chatPhoneInputContext.js';
import { onUnexpectedError } from '../../../../../../../base/common/errors.js';
import { MutableDisposable } from '../../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../../base/common/observable.js';

/**
 * Phone-aware variant of {@link AgentHostModePicker}. On phone-layout
 * viewports the desktop action-widget popover is replaced with the same
 * combined Mode + Model bottom sheet used by the workbench picker button and the
 * empty new-chat picker (see {@link IChatPhoneInputPresenter}). On
 * desktop the inherited `_showPicker` falls through to the base
 * implementation, so this class is safe to keep through viewport-class
 * transitions.
 */
export class MobileAgentHostModePicker extends AgentHostModePicker {
	private _phoneSheetOpen = false;
	private readonly _slotPresentation = this._register(new MutableDisposable());

	constructor(
		source: ISessionChatSource,
		@IActionWidgetService actionWidgetService: IActionWidgetService,
		@ISessionsProvidersService sessionsProvidersService: ISessionsProvidersService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IHoverService hoverService: IHoverService,
		@IChatPhoneInputPresenter private readonly _phonePresenter: IChatPhoneInputPresenter,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@IChatPetService protected override readonly _chatPetService: IChatPetService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IPreferencesService preferencesService: IPreferencesService,
	) {
		super(source, actionWidgetService, sessionsProvidersService, telemetryService, hoverService, _chatPetService, instantiationService, configurationService, preferencesService);
	}

	override render(container: HTMLElement): HTMLElement {
		const trigger = super.render(container);
		const slot = trigger.parentElement;
		this._slotPresentation.value = slot ? autorun(reader => {
			this._phonePresenter.enabled.read(reader);
			slot.classList.toggle(CHAT_PHONE_PICKER_OPENS_WHILE_RESOLVING_CLASS, this._phonePresenter.supportsUnifiedConfiguration);
		}) : undefined;
		return trigger;
	}

	protected override _showPicker(anchor = this._triggerElement, onHide?: () => void, listOptions?: IActionListOptions): boolean {
		if (!anchor || this._phoneSheetOpen) {
			return false;
		}
		if (this._phonePresenter.enabled.get()) {
			// Only the unified sheet disables its mode choices while settings load.
			const unified = this._phonePresenter.supportsUnifiedConfiguration;
			if (!unified && this._isCurrentlyResolvingConfig()) {
				return false;
			}
			this._phoneSheetOpen = true;
			this._phonePresenter.showCombinedModeAndModelSheet(anchor, {
				kind: 'session',
				initialSection: 'mode',
				getSessionContext: () => createChatPhoneInputSessionContext(this._session.get(), this._chat.get()),
				selectModel: unified ? undefined : modelIdentifier => {
					const chatResource = this._chat.get()?.resource;
					const inputPart = chatResource ? this._chatWidgetService.getWidgetBySessionResource(chatResource)?.inputPart : undefined;
					const previousModelIdentifier = inputPart?.selectedLanguageModel.get()?.identifier;
					const selected = inputPart?.switchModelByIdentifier(modelIdentifier, true, true) ?? false;
					if (selected && didExplicitlySwitchChatPetModel(previousModelIdentifier, modelIdentifier)) {
						this._chatPetService.unlockAchievement(ChatPetAchievementIds.ModelSwitch);
					}
					return selected;
				},
			})
				.finally(() => {
					this._phoneSheetOpen = false;
					if (anchor.isConnected) {
						anchor.focus();
					}
					onHide?.();
				}).catch(onUnexpectedError);
			return true;
		}
		return super._showPicker(anchor, onHide, listOptions);
	}
}

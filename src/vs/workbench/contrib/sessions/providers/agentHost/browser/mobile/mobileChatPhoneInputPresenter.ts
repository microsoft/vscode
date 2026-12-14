/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../../../base/common/event.js';
import { ThemeIcon } from '../../../../../../../base/common/themables.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../../../../../base/common/lifecycle.js';
import { derived, IObservable } from '../../../../../../../base/common/observable.js';
import { localize } from '../../../../../../../nls.js';
import { SessionConfigKey } from '../../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js';
import { ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { observableContextKey } from '../../../../../../../platform/observable/common/platformObservableUtils.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { IUriIdentityService } from '../../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchContribution } from '../../../../../../common/contributions.js';
import { IToggleChatModeArgs, ToggleAgentModeActionId } from '../../../../../chat/browser/actions/chatExecuteActions.js';
import { ChatPetAchievementIds, didExplicitlyEnableChatPetAutopilot } from '../../../../../chat/browser/chatPetAchievements.js';
import { IChatPetService } from '../../../../../chat/browser/chatPetService.js';
import { ChatPhoneInputPresenterRequest, IChatPhoneInputPresenter, IChatPhoneInputSessionContext, IChatPhonePresenterImpl } from '../../../../../chat/browser/widget/input/chatPhoneInputPresenter.js';
import { IModePickerDelegate } from '../../../../../chat/browser/widget/input/modePickerActionItem.js';
import { IModelPickerDelegate } from '../../../../../chat/browser/widget/input/modelPicker/modelPickerActionItem.js';
import { getModelProviderIcon } from '../../../../../chat/browser/widget/input/modelPicker/modelProviderIcons.js';
import { IChatMode } from '../../../../../chat/common/chatModes.js';
import { ILanguageModelChatMetadataAndIdentifier } from '../../../../../chat/common/languageModels.js';
import { IWorkbenchLayoutService } from '../../../../../../services/layout/browser/layoutService.js';
import { type IAgentHostSessionsProvider, isAgentHostProvider } from '../../../../common/agentHostSessionsProvider.js';
import { IFocusedSessionHostService } from '../../../../../../services/sessions/browser/sessionHost.js';
import { ISessionsProvidersService } from '../../../../browser/sessionsProvidersService.js';
import { showMobilePickerSheet, IMobilePickerSheetItem, MOBILE_PICKER_SHEET_CONFIRM } from '../../../../browser/mobile/mobilePickerSheet.js';
import { getAgentHostModeIcon } from '../agentHostModeIcon.js';
import { getModePickerProperty, getModePickerState } from '../agentHostModePickerState.js';
import { isSessionConfigWritable } from '../../../../../../../platform/agentHost/common/sessionConfigProperties.js';
import { normalizeModelPickerOptions } from '../../../../browser/chat/sessionModelPickerState.js';
import { createChatPhoneInputSessionContext, createChatPhoneInputTarget, IChatPhoneInputTarget, matchesChatPhoneInputTarget } from '../../../../browser/chatPhoneInputContext.js';

/**
 * Action id passed to the workbench `ToggleAgentModeActionId` command when
 * the user picks a mode row. The arg shape is
 * {@link IToggleChatModeArgs}.
 */
type ChatPhonePickerAction =
	| { kind: 'mode'; mode: IChatMode }
	| { kind: 'model'; model: ILanguageModelChatMetadataAndIdentifier }
	| { kind: 'agentHostMode'; property: string; value: string }
	| { kind: 'agentHostModel'; model: ILanguageModelChatMetadataAndIdentifier };

type RegisterChatPhonePickerAction = (action: ChatPhonePickerAction) => string;

/**
 * Sessions-side implementation of {@link IChatPhoneInputPresenter}.
 *
 * On phone-layout viewports of the agents window, intercepts the
 * workbench {@link ChatInputPart}'s Mode + Model pickers and routes them
 * through the shared {@link showMobilePickerSheet} bottom sheet — the
 * same primitive used by the empty new-chat input (see
 * {@link MobileChatInputConfigPicker}). Workbench code does not depend on
 * the sheet primitive: it only sees the {@link IChatPhoneInputPresenter}
 * decorator interface, so this wiring stays out of the workbench layer.
 */
class MobileChatPhoneInputPresenter extends Disposable implements IChatPhonePresenterImpl {

	readonly enabled: IObservable<boolean>;

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@ICommandService private readonly _commandService: ICommandService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
		@IFocusedSessionHostService private readonly _focusedSessionHostService: IFocusedSessionHostService,
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IChatPetService private readonly _chatPetService: IChatPetService,
	) {
		super();

		// Track the phone-layout context key (`sessionsIsPhoneLayout`) so
		// the workbench toolbar refreshes its action view items the moment
		// we cross the phone breakpoint. This key is the source of truth
		// for "is this viewport phone-classified" — the layout policy
		// updates it through the workbench's main `layout()` pass.
		const isPhoneCtx = observableContextKey<boolean>('sessionsIsPhoneLayout', contextKeyService);
		this.enabled = derived(this, reader => isPhoneCtx.read(reader) === true);
	}

	async showCombinedModeAndModelSheet(
		_target: HTMLElement,
		request: ChatPhoneInputPresenterRequest,
	): Promise<void> {
		// Side table from opaque sheet-row id back to the action it
		// represents. Mirrors {@link MobileChatInputConfigPicker} so
		// values containing `:` or other separator-unsafe characters
		// (e.g. model identifiers like `copilot:gpt-4o`) round-trip
		// safely through the sheet's string id contract.
		const idToAction = new Map<string, ChatPhonePickerAction>();
		const actionIds = new Map<string, string>();
		const registerAction = (action: ChatPhonePickerAction): string => {
			const key = action.kind === 'agentHostMode' ? JSON.stringify([action.kind, action.property, action.value])
				: JSON.stringify([action.kind, action.kind === 'mode' ? action.mode.id : action.model.identifier]);
			const id = actionIds.get(key) ?? `chat-phone-picker-row-${actionIds.size}`;
			actionIds.set(key, id);
			idToAction.set(id, action);
			return id;
		};

		const sessionContext = this._getSessionContext(request);
		const target = createChatPhoneInputTarget(sessionContext, this._uriIdentityService);
		const rawProvider = sessionContext ? this._sessionsProvidersService.getProvider(sessionContext.providerId, sessionContext.sessionId) : undefined;
		const agentHostProvider = rawProvider && isAgentHostProvider(rawProvider) ? rawProvider : undefined;
		const getCurrentSession = () => {
			const current = this._getSessionContext(request);
			return current && matchesChatPhoneInputTarget(target, current, this._uriIdentityService)
				&& this._sessionsProvidersService.getProvider(current.providerId, current.sessionId) === agentHostProvider ? current : undefined;
		};
		const itemProvider = sessionContext && agentHostProvider ? {
			onDidChange: Event.any(
				Event.map(Event.filter(agentHostProvider.onDidChangeSessionConfig, id => id === sessionContext.sessionId), () => undefined),
				Event.fromObservableLight(agentHostProvider.isSessionConfigResolving(sessionContext.sessionId, sessionContext.chatResource)),
			),
			getItems: () => {
				idToAction.clear();
				const current = getCurrentSession();
				return current ? this._buildAgentHostSheetItems(current, agentHostProvider, registerAction) : [];
			},
		} : undefined;
		let sheetItems: IMobilePickerSheetItem[];
		if (itemProvider) {
			sheetItems = itemProvider.getItems();
		} else {
			if (request.kind !== 'delegates') {
				return;
			}
			sheetItems = this._buildDelegateSheetItems(request.modeDelegate, request.modelDelegate, registerAction);
		}

		if (sheetItems.length === 0) {
			return;
		}

		// Use `stayOpenOnSelect` so tapping a row applies the choice but
		// keeps the sheet visible until the user explicitly hits Done
		// (or the backdrop / Escape). This matches the multi-property
		// sheets in the agents window where users adjust several values
		// in one session.
		await showMobilePickerSheet(
			this._layoutService.mainContainer,
			localize('chatPhoneInput.title', "Configure Session"),
			sheetItems,
			{
				stayOpenOnSelect: true,
				itemProvider,
				onDidSelect: async id => {
					if (itemProvider && !getCurrentSession()) {
						return MOBILE_PICKER_SHEET_CONFIRM;
					}
					const action = idToAction.get(id);
					if (!action) {
						return;
					}
					try {
						await this._performAction(action, target, request);
					} catch (error) {
						this._notificationService.error(error);
					}
					if (action.kind === 'agentHostMode' && itemProvider) {
						return getCurrentSession() ? { items: itemProvider.getItems() } : MOBILE_PICKER_SHEET_CONFIRM;
					}
					return;
				},
			},
		);
	}

	private _buildAgentHostSheetItems(
		session: IChatPhoneInputSessionContext,
		provider: IAgentHostSessionsProvider,
		registerAction: RegisterChatPhonePickerAction,
	): IMobilePickerSheetItem[] {
		const items: IMobilePickerSheetItem[] = [];
		const config = provider.getSessionConfig(session.sessionId, session.chatResource);
		const mode = getModePickerState(config);

		mode?.items.forEach((item, index) => items.push({
			id: registerAction({ kind: 'agentHostMode', property: mode.key, value: item.value }),
			label: item.label,
			description: item.description,
			icon: mode.key === SessionConfigKey.Mode ? getAgentHostModeIcon(item.value) : undefined,
			checked: item.value === mode.current,
			disabled: provider.isSessionConfigResolving(session.sessionId, session.chatResource).get() || !isSessionConfigWritable(mode.schema, provider.getCreateSessionConfig(session.sessionId) !== undefined),
			sectionTitle: index === 0 ? localize('chatPhoneInput.modeSection', "Agent Mode") : undefined,
		}));

		const models = provider.getModelsSnapshot(session.sessionId).models;
		const currentModelId = session.modelId;
		models.forEach((model, index) => items.push({
			id: registerAction({ kind: 'agentHostModel', model }),
			label: model.metadata.name,
			icon: getModelProviderIcon(model),
			checked: model.identifier === currentModelId,
			sectionTitle: index === 0 ? localize('chatPhoneInput.modelSection', "Model") : undefined,
		}));

		const options = normalizeModelPickerOptions(provider.getModelPickerOptions(session.sessionId));
		if (models.length === 0 && !options.showAutoModel) {
			items.push({
				id: 'chat-phone-picker-no-models',
				label: localize('chatPhoneInput.noModels', "No models available"),
				disabled: true,
				sectionTitle: localize('chatPhoneInput.modelSection', "Model"),
			});
		}
		return items;
	}

	private _buildDelegateSheetItems(
		modeDelegate: IModePickerDelegate,
		modelDelegate: IModelPickerDelegate,
		registerAction: RegisterChatPhonePickerAction,
	): IMobilePickerSheetItem[] {
		const items: IMobilePickerSheetItem[] = [];
		const modes = modeDelegate.currentChatModes.get();
		const currentMode = modeDelegate.currentMode.get();
		[...modes.builtin, ...modes.custom].forEach((mode, index) => {
			const icon = mode.icon.get();
			items.push({
				id: registerAction({ kind: 'mode', mode }),
				label: mode.label.get(),
				icon: ThemeIcon.isThemeIcon(icon) ? icon : undefined,
				checked: mode.id === currentMode.id,
				sectionTitle: index === 0 ? localize('chatPhoneInput.modeSection', "Agent Mode") : undefined,
			});
		});

		const currentModel = modelDelegate.currentModel.get();
		modelDelegate.getModels().forEach((model, index) => items.push({
			id: registerAction({ kind: 'model', model }),
			label: model.metadata.name,
			icon: getModelProviderIcon(model),
			checked: model.identifier === currentModel?.identifier,
			sectionTitle: index === 0 ? localize('chatPhoneInput.modelSection', "Model") : undefined,
		}));
		return items;
	}

	private async _performAction(
		action: ChatPhonePickerAction,
		target: IChatPhoneInputTarget | undefined,
		request: ChatPhoneInputPresenterRequest,
	): Promise<void> {
		const session = this._getSessionContext(request);
		if (!matchesChatPhoneInputTarget(target, session, this._uriIdentityService)) {
			return;
		}
		const provider = session ? this._sessionsProvidersService.getProvider(session.providerId, session.sessionId) : undefined;
		const agentHostProvider = provider && isAgentHostProvider(provider) ? provider : undefined;

		switch (action.kind) {
			case 'mode':
				if (request.kind === 'delegates') {
					this._commandService.executeCommand(
						ToggleAgentModeActionId,
						{ modeId: action.mode.id, sessionResource: request.modeDelegate.sessionResource() } satisfies IToggleChatModeArgs,
					).catch(() => { });
				}
				break;
			case 'model':
				if (request.kind === 'delegates') {
					request.modelDelegate.setModel(action.model);
				}
				break;
			case 'agentHostMode':
				if (session && agentHostProvider && !agentHostProvider.isSessionConfigResolving(session.sessionId, session.chatResource).get()) {
					const config = agentHostProvider.getSessionConfig(session.sessionId, session.chatResource);
					const property = getModePickerProperty(config?.schema);
					if (property?.key === action.property && property.schema.enum?.includes(action.value) && isSessionConfigWritable(property.schema, agentHostProvider.getCreateSessionConfig(session.sessionId) !== undefined)) {
						const previousMode = String(config?.values[property.key] ?? property.schema.default ?? '');
						const operation = agentHostProvider.setSessionConfigValue(session.sessionId, session.chatResource, property.key, action.value);
						agentHostProvider.trackSessionConfigOperation?.(session.sessionId, operation);
						await operation;
						if (property.key === SessionConfigKey.Mode && didExplicitlyEnableChatPetAutopilot(previousMode, action.value)) {
							this._chatPetService.unlockAchievement(ChatPetAchievementIds.AutopilotEnabled);
						}
					}
				}
				break;
			case 'agentHostModel':
				if (session && agentHostProvider) {
					if (request.kind === 'delegates') {
						request.modelDelegate.setModel(action.model);
					} else {
						request.selectModel?.(action.model.identifier);
					}
				}
				break;
		}
	}

	private _getSessionContext(request: ChatPhoneInputPresenterRequest): IChatPhoneInputSessionContext | undefined {
		return request.kind === 'session'
			? request.getSessionContext()
			: createChatPhoneInputSessionContext(this._focusedSessionHostService.focusedHost.get().session.get(), this._focusedSessionHostService.focusedHost.get().chat.get());
	}
}

export class MobileChatPhoneInputPresenterContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.mobileChatPhoneInputPresenter';

	private readonly _registration = this._register(new MutableDisposable<IDisposable>());

	constructor(
		@IChatPhoneInputPresenter presenter: IChatPhoneInputPresenter,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		const impl = this._register(instantiationService.createInstance(MobileChatPhoneInputPresenter));

		// Keep the registration mounted for the lifetime of the
		// contribution. The workbench presenter's `enabled` observable
		// already gates the actual sheet path on phone layout, so no
		// dynamic mount/unmount is needed here.
		this._registration.value = presenter.setImpl(impl);
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAction } from '../../../../../../base/common/actions.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Iterable } from '../../../../../../base/common/iterator.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IActionWidgetDropdownAction } from '../../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { MenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IManagedSettingsService } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IAgentSdkSetupService } from '../../../../../services/agentHost/browser/agentSdkSetupService.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';
import { ACTION_ID_NEW_CHAT } from '../../actions/chatActions.js';
import { AgentSessionProviders, AgentSessionTarget, getAgentCanContinueIn, getAgentSessionProvider, isAgentHostTarget, isFirstPartyAgentSessionProvider } from '../../agentSessions/agentSessions.js';
import { ISessionTypePickerDelegate } from '../../chat.js';
import { IChatHarnessSwitchFeedbackSurveyService } from '../../feedbackSurvey/chatHarnessSwitchFeedbackSurveyService.js';
import { ILocalHarnessDeprecationNoticeService } from '../../agentSessions/localHarnessDeprecationNotice.js';
import { IChatInputPickerOptions } from './chatInputPickerActionItem.js';
import { ISessionTypeItem, SessionTypePickerActionItem } from './sessionTargetPickerActionItem.js';
import { ISCMService } from '../../../../scm/common/scm.js';
import { ILocalChatAvailabilityService } from '../../../common/localChatAvailability.js';

/**
 * Action view item for delegating to a remote session (Background or Cloud).
 * This picker allows switching to remote execution providers when the session is not empty.
 */
export class DelegationSessionPickerActionItem extends SessionTypePickerActionItem {

	constructor(
		action: MenuItemAction,
		chatSessionPosition: 'sidebar' | 'editor',
		delegate: ISessionTypePickerDelegate,
		pickerOptions: IChatInputPickerOptions,
		inputUri: URI,
		@IActionWidgetService actionWidgetService: IActionWidgetService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatSessionsService chatSessionsService: IChatSessionsService,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
		@ILanguageModelsService languageModelsService: ILanguageModelsService,
		@IConfigurationService configurationService: IConfigurationService,
		@IStorageService storageService: IStorageService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IAgentHostEnablementService agentHostEnablementService: IAgentHostEnablementService,
		@IAgentSdkSetupService agentSdkSetupService: IAgentSdkSetupService,
		@IChatHarnessSwitchFeedbackSurveyService harnessSwitchFeedbackSurveyService: IChatHarnessSwitchFeedbackSurveyService,
		@ISCMService private readonly scmService: ISCMService,
		@IManagedSettingsService managedSettingsService: IManagedSettingsService,
		@ILocalChatAvailabilityService localChatAvailabilityService: ILocalChatAvailabilityService,
		@ILocalHarnessDeprecationNoticeService localHarnessDeprecationNoticeService: ILocalHarnessDeprecationNoticeService,
	) {
		super(action, chatSessionPosition, delegate, pickerOptions, inputUri, actionWidgetService, keybindingService, contextKeyService, chatSessionsService, commandService, openerService, telemetryService, chatEntitlementService, languageModelsService, configurationService, storageService, workspaceContextService, agentHostEnablementService, agentSdkSetupService, harnessSwitchFeedbackSurveyService, managedSettingsService, localChatAvailabilityService, localHarnessDeprecationNoticeService);
	}

	protected override _run(sessionTypeItem: ISessionTypeItem): void {
		const previousTarget = this._getSelectedSessionType() ?? this._getDefaultSessionType();
		this._reportCopilotHarnessTargetChanged(sessionTypeItem.type);
		this._promptForCopilotToLocalSwitch(previousTarget, sessionTypeItem.type);
		if (this.delegate.setPendingDelegationTarget) {
			this.delegate.setPendingDelegationTarget(sessionTypeItem.type);
		}
		if (this.element) {
			this.renderLabel(this.element);
		}
	}

	protected override _getSelectedSessionType(): AgentSessionTarget | undefined {
		const delegationTarget = this.delegate.getPendingDelegationTarget ? this.delegate.getPendingDelegationTarget() : undefined;
		if (delegationTarget) {
			return delegationTarget;
		}
		return this.delegate.getActiveSessionProvider();
	}

	protected override getTooltip(): string {
		const activeProvider = this.delegate.getActiveSessionProvider();
		if (activeProvider !== undefined && isAgentHostTarget(activeProvider)) {
			return '';
		}
		return super.getTooltip();
	}

	protected override _isSessionTypeEnabled(type: AgentSessionTarget): boolean {
		const allContributions = this.chatSessionsService.getAllChatSessionContributions();
		const contribution = allContributions.find(contribution => getAgentSessionProvider(contribution.type) === type || contribution.type === type);

		const activeProvider = this.delegate.getActiveSessionProvider();
		if (!this._isSessionsWindow && activeProvider !== AgentSessionProviders.Local) {
			return false;
		}
		if (this._isSessionsWindow && activeProvider !== AgentSessionProviders.Background) {
			return false;
		}

		// In the sessions window, cloud delegation requires a git repository
		if (this._isSessionsWindow && type === AgentSessionProviders.Cloud && !this._hasGitRepository()) {
			return false;
		}

		if (contribution && !contribution.canDelegate && activeProvider !== type /* Allow switching back to active type */) {
			return false;
		}

		return this._getSelectedSessionType() !== type; // Always allow switching back to active session
	}

	private _hasGitRepository(): boolean {
		if (this.delegate.hasGitRepository) {
			return this.delegate.hasGitRepository();
		}
		return !Iterable.isEmpty(this.scmService.repositories);
	}

	protected override _isVisible(type: AgentSessionTarget): boolean {
		// In the sessions window, never offer the plain Local (in-place) target;
		// agent host and remote targets remain available via getAgentCanContinueIn.
		if (this._isSessionsWindow && type === AgentSessionProviders.Local) {
			return false;
		}

		if (this.delegate.getActiveSessionProvider() === type) {
			return true; // Always show active session type
		}
		if (this._isSessionsWindow && type === AgentSessionProviders.Background && this.chatSessionsService.getChatSessionContribution(AgentSessionProviders.AgentHostCopilot)) {
			return false;
		}

		// Apply the same visibility guards as the new-session picker.
		if (!super._isVisible(type)) {
			return false;
		}

		return getAgentCanContinueIn(type);
	}

	protected override _getSessionCategory(sessionTypeItem: ISessionTypeItem) {
		if (isFirstPartyAgentSessionProvider(sessionTypeItem.type)) {
			return { label: localize('continueIn', "Continue In"), order: 1, showHeader: true };
		}
		return { label: localize('continueInThirdParty', "Continue In (Third Party)"), order: 2, showHeader: false };
	}

	protected override _getSessionDescription(sessionTypeItem: ISessionTypeItem): string | undefined {
		return undefined;
	}

	protected override _getLearnMore(): IAction {
		const learnMoreUrl = 'https://aka.ms/vscode-agent-handoff';
		return {
			id: 'workbench.action.chat.agentOverview.learnMoreHandOff',
			label: localize('chat.learnMoreAgentHandOff', "Learn about agent handoff..."),
			tooltip: learnMoreUrl,
			class: undefined,
			enabled: true,
			run: async () => {
				await this.openerService.open(URI.parse(learnMoreUrl));
			}
		};
	}

	protected override _getAdditionalActions(): IActionWidgetDropdownAction[] {
		if (this._isSessionsWindow) {
			return [];
		}
		return [{
			id: 'newChatSession',
			class: undefined,
			label: localize('chat.newChatSession', "New Chat Session"),
			tooltip: '',
			hover: { content: '' },
			checked: false,
			icon: Codicon.plus,
			enabled: true,
			category: { label: localize('chat.newChatSession.category', "New Chat Session"), order: 0, showHeader: false },
			description: this.keybindingService.lookupKeybinding(ACTION_ID_NEW_CHAT)?.getLabel() || undefined,
			run: async () => {
				this.commandService.executeCommand(ACTION_ID_NEW_CHAT, this.chatSessionPosition);
			},
		}];
	}
}

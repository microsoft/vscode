/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { localize } from '../../../../../../nls.js';
import { isRemoteAgentHostSessionType } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import { agentHostAuthority } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IRemoteAgentService } from '../../../../../services/remote/common/remoteAgentService.js';
import { getRemoteCopilotAgentHostAuthority } from '../../../common/chatSessionsService.js';
import { MANAGE_CHAT_COMMAND_ID } from '../../../common/constants.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';
import { ChatInputNotificationActionKind, ChatInputNotificationSeverity, IChatInputNotificationCommandAction, IChatInputNotificationContext, IChatInputNotificationService } from '../../widget/input/chatInputNotificationService.js';
import { IAgentHostModelSourceStatusService } from './agentHostModelSourceStatusService.js';

const REMOTE_BYOK_NOTIFICATION_ID = 'agentHost.remoteByok';
const UNAVAILABLE_BYOK_MODELS_NOTIFICATION_ID = 'agentHost.remoteByok.unavailableModels';
const REMOTE_BYOK_NOTIFICATION_DISABLED_STORAGE_KEY = 'chat.agentHost.remoteByokNotification.disabled';
const DISABLE_REMOTE_BYOK_NOTIFICATION_COMMAND = 'workbench.action.chat.disableRemoteByokNotification';

/**
 * Warns in a remote Copilot session that the user's BYOK models aren't available there: in the editor window when
 * none of them are, and in either window while the session's host calls BYOK models directly but not some of the
 * user's, with an action that shows why for each model.
 */
export class AgentHostRemoteByokNotificationContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentHostRemoteByokNotification';

	private _shownContext: IChatInputNotificationContext | undefined;
	/** The warnings shown in {@link _shownContext}. */
	private readonly _shownIds = new Set<string>();
	/** Dismissing either variant hides both in this window. */
	private _dismissedByUser = false;
	private readonly _remoteWorkspaceDismissalKey: string | undefined;
	/** Whether this contribution is dismissing a shown warning that no longer applies, rather than the user dismissing it. */
	private _dismissingIneligible = false;

	constructor(
		@IChatInputNotificationService private readonly _notificationService: IChatInputNotificationService,
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IStorageService private readonly _storageService: IStorageService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@IRemoteAgentService private readonly _remoteAgentService: IRemoteAgentService,
		@IAgentHostModelSourceStatusService private readonly _modelSourceStatusService: IAgentHostModelSourceStatusService,
	) {
		super();

		this._register(toDisposable(() => {
			this._notificationService.deleteNotification(REMOTE_BYOK_NOTIFICATION_ID);
			this._notificationService.deleteNotification(UNAVAILABLE_BYOK_MODELS_NOTIFICATION_ID);
		}));
		this._register(CommandsRegistry.registerCommand(DISABLE_REMOTE_BYOK_NOTIFICATION_COMMAND, () => {
			this._storageService.store(REMOTE_BYOK_NOTIFICATION_DISABLED_STORAGE_KEY, true, StorageScope.PROFILE, StorageTarget.USER);
		}));
		this._register(Event.any(
			this._languageModelsService.onDidChangeLanguageModels,
			this._languageModelsService.onDidChangeModelVisibility,
			this._chatEntitlementService.onDidChangeSentiment,
			this._remoteAgentHostService.onDidChangeConnections,
			this._modelSourceStatusService.onDidChange,
			this._storageService.onDidChangeValue(StorageScope.PROFILE, REMOTE_BYOK_NOTIFICATION_DISABLED_STORAGE_KEY, this._store),
		)(() => this._refresh()));

		const remoteConnection = this._remoteAgentService.getConnection();
		if (this._environmentService.remoteAuthority && remoteConnection) {
			this._remoteWorkspaceDismissalKey = `chat.agentHost.remoteByokNotification.dismissed.${encodeURIComponent(this._environmentService.remoteAuthority)}`;
			this._register(this._storageService.onDidChangeValue(StorageScope.PROFILE, this._remoteWorkspaceDismissalKey, this._store)(() => this._refresh()));
			this._register(remoteConnection.onDidStateChange(() => this._refresh()));
		}

		const mute = {
			commandId: DISABLE_REMOTE_BYOK_NOTIFICATION_COMMAND,
			tooltip: localize('agentHost.remoteByok.dontShowAgain', "Don't Show Again"),
		};
		const description = localize('agentHost.remoteByok.description', "Use a GitHub Copilot model for this session, or switch to the local agent harness to use your own models.");
		this._notificationService.setNotification({
			id: REMOTE_BYOK_NOTIFICATION_ID,
			severity: ChatInputNotificationSeverity.Warning,
			message: localize('agentHost.remoteByok.message', "Your bring your own key (BYOK) models aren't available in this remote Copilot session."),
			description,
			actions: [],
			when: context => this._isEligible(REMOTE_BYOK_NOTIFICATION_ID, context),
			// Shown for a host that calls BYOK models directly only while it can call none of the user's.
			resolveBody: context => {
				const authority = getRemoteCopilotAgentHostAuthority(context.sessionType, this._environmentService.remoteAuthority);
				if (!authority || !this._modelSourceStatusService.canServe(authority)) {
					return { description, actions: [] };
				}
				return {
					description: localize('agentHost.remoteByok.unreachableDescription', "This agent host only uses models it can call directly, not models with settings it can't apply, such as model options or request headers that may carry credentials. Use a GitHub Copilot model for this session, or switch to the local agent harness to use your own models."),
					actions: this._hasUnavailableModels(authority) ? [this._createShowReasonsAction(context)] : [],
				};
			},
			onDidShow: context => this._onDidShow(REMOTE_BYOK_NOTIFICATION_ID, context),
			onDismiss: () => this._onDidDismiss(),
			dismissible: true,
			autoDismissOnMessage: false,
			mute,
		});
		this._notificationService.setNotification({
			id: UNAVAILABLE_BYOK_MODELS_NOTIFICATION_ID,
			severity: ChatInputNotificationSeverity.Warning,
			message: localize('agentHost.remoteByok.someUnavailable.message', "Some of your bring your own key (BYOK) models aren't available in this remote Copilot session."),
			description: undefined,
			actions: [],
			when: context => this._isEligible(UNAVAILABLE_BYOK_MODELS_NOTIFICATION_ID, context),
			resolveBody: context => ({
				description: localize('agentHost.remoteByok.someUnavailable.description', "This agent host only uses models it can call directly. To use the others, switch to the local agent harness."),
				actions: [this._createShowReasonsAction(context)],
			}),
			onDidShow: context => this._onDidShow(UNAVAILABLE_BYOK_MODELS_NOTIFICATION_ID, context),
			onDismiss: () => this._onDidDismiss(),
			dismissible: true,
			autoDismissOnMessage: false,
			mute,
		});
	}

	/** Opens the Language Models editor for the session's agent host, which says why it doesn't have each model. */
	private _createShowReasonsAction(context: IChatInputNotificationContext): IChatInputNotificationCommandAction {
		return {
			kind: ChatInputNotificationActionKind.Command,
			label: localize('agentHost.remoteByok.showReasons', "Show Reasons"),
			commandId: MANAGE_CHAT_COMMAND_ID,
			commandArgs: [undefined, context.sessionType],
			keepOpen: true,
			telemetryActionId: 'showReasons',
		};
	}

	private _onDidShow(id: string, context: IChatInputNotificationContext): void {
		this._shownIds.add(id);
		if (!this._shownContext) {
			this._shownContext = context;
			this._notificationService.refresh();
		}
	}

	private _onDidDismiss(): void {
		if (this._dismissingIneligible) {
			return;
		}
		this._dismissedByUser = true;
		if (this._remoteWorkspaceDismissalKey && this._shownContext?.sessionType && !isRemoteAgentHostSessionType(this._shownContext.sessionType)) {
			this._storageService.store(this._remoteWorkspaceDismissalKey, true, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}

	private _refresh(): void {
		// Once a shown warning becomes ineligible, do not show it again in this instance. Another variant can replace it.
		for (const id of this._shownIds) {
			if (this._shownContext && !this._isEligible(id, this._shownContext)) {
				this._dismissingIneligible = true;
				try {
					this._notificationService.dismissNotification(id);
				} finally {
					this._dismissingIneligible = false;
				}
			}
		}
		this._notificationService.refresh();
	}

	/** Whether the agent host calls BYOK models directly, and doesn't have some that the user hasn't hidden. */
	private _hasUnavailableModels(authority: string): boolean {
		return [...this._modelSourceStatusService.getUnavailableModels(authority).keys()].some(identifier => !this._languageModelsService.isModelHidden(identifier));
	}

	private _isEligible(notificationId: string, context: IChatInputNotificationContext): boolean {
		// Wait for an initialized session of a remotely running Copilot harness, and respect hidden AI features and permanent muting.
		const authority = getRemoteCopilotAgentHostAuthority(context.sessionType, this._environmentService.remoteAuthority);
		if (!context.sessionResource || !context.sessionType || !authority
			|| this._dismissedByUser
			|| this._chatEntitlementService.sentiment.hidden
			|| this._storageService.getBoolean(REMOTE_BYOK_NOTIFICATION_DISABLED_STORAGE_KEY, StorageScope.PROFILE, false)) {
			return false;
		}
		// Keep the warning in the first input and session that displayed it, rather than repeating in new chats.
		if (this._shownContext && (
			!isEqual(this._shownContext.inputUri, context.inputUri)
			|| !isEqual(this._shownContext.sessionResource, context.sessionResource)
			|| this._shownContext.sessionType !== context.sessionType
		)) {
			return false;
		}
		// Require actual resolved client-side BYOK models, excluding stale cache entries and host-specific copies.
		const hasByokModels = this._languageModelsService.getLanguageModelIds().some(id => {
			const model = this._languageModelsService.lookupLanguageModel(id);
			return model?.isBYOK && !model.targetChatSessionType && this._languageModelsService.hasResolvedVendor(model.vendor);
		});
		if (!hasByokModels) {
			return false;
		}
		// A host that calls this window's BYOK models directly has them, unless it can't call some of them. The Agents
		// window only warns about models the host could have, and says why it doesn't.
		const serving = this._modelSourceStatusService.isServing(authority);
		const eligible = notificationId === UNAVAILABLE_BYOK_MODELS_NOTIFICATION_ID
			? serving && this._hasUnavailableModels(authority)
			: !serving && (!this._environmentService.isSessionsWindow || this._hasUnavailableModels(authority));
		if (!eligible) {
			return false;
		}
		// A separately selected remote host must itself be connected; another host's connection is not enough.
		if (isRemoteAgentHostSessionType(context.sessionType)) {
			return this._remoteAgentHostService.connections.some(connection =>
				agentHostAuthority(connection.address) === authority && RemoteAgentHostConnectionStatus.isConnected(connection.status));
		}
		// The otherwise-local Copilot harness runs remotely when the editor workspace has a live remote connection.
		return this._remoteAgentService.getConnection()?.isConnected === true
			&& !(this._remoteWorkspaceDismissalKey && this._storageService.getBoolean(this._remoteWorkspaceDismissalKey, StorageScope.PROFILE, false));
	}
}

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
import { ILanguageModelsService } from '../../../common/languageModels.js';
import { ChatInputNotificationSeverity, IChatInputNotificationContext, IChatInputNotificationService } from '../../widget/input/chatInputNotificationService.js';
import { IAgentHostModelSourceStatusService } from './agentHostModelSourceStatusService.js';

const REMOTE_BYOK_NOTIFICATION_ID = 'agentHost.remoteByok';
const REMOTE_BYOK_NOTIFICATION_DISABLED_STORAGE_KEY = 'chat.agentHost.remoteByokNotification.disabled';
const DISABLE_REMOTE_BYOK_NOTIFICATION_COMMAND = 'workbench.action.chat.disableRemoteByokNotification';

export class AgentHostRemoteByokNotificationContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentHostRemoteByokNotification';

	private _shownContext: IChatInputNotificationContext | undefined;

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

		// This warning is only relevant to the editor window, not the Agents window.
		if (this._environmentService.isSessionsWindow) {
			return;
		}

		this._register(toDisposable(() => this._notificationService.deleteNotification(REMOTE_BYOK_NOTIFICATION_ID)));
		this._register(CommandsRegistry.registerCommand(DISABLE_REMOTE_BYOK_NOTIFICATION_COMMAND, () => {
			this._storageService.store(REMOTE_BYOK_NOTIFICATION_DISABLED_STORAGE_KEY, true, StorageScope.PROFILE, StorageTarget.USER);
		}));
		this._register(Event.any(
			this._languageModelsService.onDidChangeLanguageModels,
			this._chatEntitlementService.onDidChangeSentiment,
			this._remoteAgentHostService.onDidChangeConnections,
			this._modelSourceStatusService.onDidChange,
			this._storageService.onDidChangeValue(StorageScope.PROFILE, REMOTE_BYOK_NOTIFICATION_DISABLED_STORAGE_KEY, this._store),
		)(() => this._refresh()));

		const remoteConnection = this._remoteAgentService.getConnection();
		if (this._environmentService.remoteAuthority && remoteConnection) {
			this._register(remoteConnection.onDidStateChange(() => this._refresh()));
		}

		const description = localize('agentHost.remoteByok.description', "Use a GitHub Copilot model for this session, or switch to the local agent harness to use your own models.");
		this._notificationService.setNotification({
			id: REMOTE_BYOK_NOTIFICATION_ID,
			severity: ChatInputNotificationSeverity.Warning,
			message: localize('agentHost.remoteByok.message', "Your bring your own key (BYOK) models aren't available in this remote Copilot session."),
			description,
			actions: [],
			when: context => this._isEligible(context),
			// Shown for a host that calls BYOK models directly only while it can call none of the user's.
			resolveBody: context => {
				const authority = getRemoteCopilotAgentHostAuthority(context.sessionType, this._environmentService.remoteAuthority);
				return {
					description: authority && this._modelSourceStatusService.canServe(authority)
						? localize('agentHost.remoteByok.unreachableDescription', "This agent host only uses models it can call directly, not models with settings it can't apply, such as model options or request headers that may carry credentials. Use a GitHub Copilot model for this session, or switch to the local agent harness to use your own models.")
						: description,
					actions: [],
				};
			},
			onDidShow: context => {
				if (!this._shownContext) {
					this._shownContext = context;
					this._notificationService.refresh();
				}
			},
			dismissible: true,
			autoDismissOnMessage: false,
			mute: {
				commandId: DISABLE_REMOTE_BYOK_NOTIFICATION_COMMAND,
				tooltip: localize('agentHost.remoteByok.dontShowAgain', "Don't Show Again"),
			},
		});
	}

	private _refresh(): void {
		// Once a shown warning becomes ineligible, do not show it again in this instance.
		if (this._shownContext && !this._isEligible(this._shownContext)) {
			this._notificationService.dismissNotification(REMOTE_BYOK_NOTIFICATION_ID);
		}
		this._notificationService.refresh();
	}

	private _isEligible(context: IChatInputNotificationContext): boolean {
		// Wait for an initialized session of a remotely running Copilot harness, and respect hidden AI features and permanent muting.
		const authority = getRemoteCopilotAgentHostAuthority(context.sessionType, this._environmentService.remoteAuthority);
		if (!context.sessionResource || !context.sessionType || !authority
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
		// A host that calls this window's BYOK models directly has them.
		if (this._modelSourceStatusService.isServing(authority)) {
			return false;
		}
		// A separately selected remote host must itself be connected; another host's connection is not enough.
		if (isRemoteAgentHostSessionType(context.sessionType)) {
			return this._remoteAgentHostService.connections.some(connection =>
				agentHostAuthority(connection.address) === authority && RemoteAgentHostConnectionStatus.isConnected(connection.status));
		}
		// The otherwise-local Copilot harness runs remotely when the editor workspace has a live remote connection.
		return this._remoteAgentService.getConnection()?.isConnected === true;
	}
}

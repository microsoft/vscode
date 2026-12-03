/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { localize } from '../../../../../../nls.js';
import { AMBIENT_AGENT_HOST_AUTHORITY } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { isCopilotAgentHostSessionType, isRemoteAgentHostSessionType, parseAgentHostHarness, parseRemoteAgentHostSessionTypeAuthority } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import { agentHostAuthority } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IRemoteAgentService } from '../../../../../services/remote/common/remoteAgentService.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';
import { ChatInputNotificationSeverity, IChatInputNotificationContext, IChatInputNotificationService } from '../../widget/input/chatInputNotificationService.js';
import { IAgentHostModelSourceStatusService } from './agentHostModelSourceRegistrar.js';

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

		this._notificationService.setNotification({
			id: REMOTE_BYOK_NOTIFICATION_ID,
			severity: ChatInputNotificationSeverity.Warning,
			message: localize('agentHost.remoteByok.unavailableModels', "Some of your language models are unavailable in this remote Copilot session."),
			description: localize('agentHost.remoteByok.chooseAvailableModel', "Choose a model available in this session, or switch to the local agent harness to use your other models."),
			actions: [],
			when: context => this._isEligible(context),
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
		// Wait for an initialized Copilot session and respect hidden AI features and permanent muting.
		if (!context.sessionResource || !context.sessionType || !isCopilotAgentHostSessionType(context.sessionType)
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
		let authority: string;
		// A separately selected remote host must itself be connected; another host's connection is not enough.
		if (isRemoteAgentHostSessionType(context.sessionType)) {
			const provider = parseAgentHostHarness(context.sessionType);
			const remoteAuthority = provider && parseRemoteAgentHostSessionTypeAuthority(context.sessionType, provider);
			if (!remoteAuthority || !this._remoteAgentHostService.connections.some(connection =>
				agentHostAuthority(connection.address) === remoteAuthority && RemoteAgentHostConnectionStatus.isConnected(connection.status))) {
				return false;
			}
			authority = remoteAuthority;
		} else {
			// The editor's Copilot harness runs remotely when the editor workspace has a live remote connection.
			if (!this._environmentService.remoteAuthority || this._remoteAgentService.getConnection()?.isConnected !== true) {
				return false;
			}
			authority = AMBIENT_AGENT_HOST_AUTHORITY;
		}
		const servingModels = this._modelSourceStatusService.getServingModels(authority);
		// Exclude stale models, host-specific copies and models already served by this host.
		return this._languageModelsService.getLanguageModelIds().some(id => {
			const model = this._languageModelsService.lookupLanguageModel(id);
			return model?.isBYOK && !model.targetChatSessionType && this._languageModelsService.hasResolvedVendor(model.vendor) && !servingModels?.has(id);
		});
	}
}

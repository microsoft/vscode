/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, DisposableStore, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { readSessionPolicyHelperFailure, type ISessionPolicyHelperFailure } from '../../../../../../platform/agentHost/common/meta/agentPolicyHelperFailureMeta.js';
import { type IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { type SessionState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { PolicyHelperNoticeEnabledSettingId } from '../../copilotPolicyHelperConfiguration.js';
import { ChatInputNotificationActionKind, ChatInputNotificationSeverity, IChatInputNotificationService, type IChatInputNotificationAction } from '../../widget/input/chatInputNotificationService.js';

/**
 * Shows the Policy Helper failure that the agent host projects into a session's
 * metadata: a warning when the session continues without the helper's settings,
 * an error when customization is locked.
 */
export class AgentHostPolicyHelperNotification extends Disposable {
	private readonly _trackedSessions = this._register(new DisposableMap<string>());
	private readonly _failures = new ResourceMap<ISessionPolicyHelperFailure>();

	constructor(
		@IChatInputNotificationService private readonly _notificationService: IChatInputNotificationService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) {
		super();

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PolicyHelperNoticeEnabledSettingId)) {
				for (const sessionResource of this._failures.keys()) {
					this._updateNotification(sessionResource);
				}
			}
		}));
	}

	trackSession(sessionResource: URI, subscription: IAgentSubscription<SessionState>): IDisposable {
		const key = sessionResource.toString();
		const store = new DisposableStore();
		this._trackedSessions.set(key, store);
		const update = (state: SessionState | Error | undefined) => {
			const failure = state && !(state instanceof Error) ? readSessionPolicyHelperFailure(state) : undefined;
			if (failure) {
				this._failures.set(sessionResource, failure);
			} else {
				this._failures.delete(sessionResource);
			}
			this._updateNotification(sessionResource);
		};
		store.add(subscription.onDidChange(update));
		update(subscription.value);
		store.add(toDisposable(() => {
			this._failures.delete(sessionResource);
			this._notificationService.deleteNotification(this._notificationId(sessionResource));
		}));
		return toDisposable(() => this._trackedSessions.deleteAndDispose(key));
	}

	private _updateNotification(sessionResource: URI): void {
		const failure = this._failures.get(sessionResource);
		if (!failure || !this._configurationService.getValue<boolean>(PolicyHelperNoticeEnabledSettingId)) {
			this._notificationService.deleteNotification(this._notificationId(sessionResource));
			return;
		}

		const isWarning = failure.level === 'warning';
		const actions: IChatInputNotificationAction[] = failure.helpUrl ? [{
			kind: ChatInputNotificationActionKind.Command,
			label: localize('policyHelperFailure.learnMore', "Learn More"),
			commandId: 'vscode.open',
			commandArgs: [URI.parse(failure.helpUrl)],
		}] : [];
		this._notificationService.setNotification({
			id: this._notificationId(sessionResource),
			telemetryId: 'copilot.policyHelperFailure',
			severity: isWarning ? ChatInputNotificationSeverity.Warning : ChatInputNotificationSeverity.Error,
			message: isWarning
				? localize('policyHelperFailure.warning', "Warning")
				: localize('policyHelperFailure.error', "Managed policy could not be determined"),
			description: isWarning
				? localize('policyHelperFailure.warningDescription', "Managed policy could not be refreshed. Continuing with the current setup.")
				: localize('policyHelperFailure.errorDescription', "Customization is locked until the policy helper succeeds."),
			actions,
			dismissible: false,
			autoDismissOnMessage: false,
			sessionResources: [sessionResource],
		});
	}

	private _notificationId(sessionResource: URI): string {
		return `copilot.policyHelperFailure.${sessionResource.toString()}`;
	}
}

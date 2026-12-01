/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { withSessionPolicyHelperFailure, type ISessionPolicyHelperFailure } from '../../../../../../platform/agentHost/common/meta/agentPolicyHelperFailureMeta.js';
import { type IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { createSessionState, SessionStatus, type SessionState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ConfigurationTarget } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AgentHostPolicyHelperNotification } from '../../../browser/agentSessions/agentHost/agentHostPolicyHelperNotification.js';
import { PolicyHelperNoticeEnabledSettingId } from '../../../browser/copilotPolicyHelperConfiguration.js';
import { ChatInputNotificationSeverity, type IChatInputNotification, type IChatInputNotificationService } from '../../../browser/widget/input/chatInputNotificationService.js';

suite('AgentHostPolicyHelperNotification', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const sessionResource = URI.parse('vscode-chat-session://agent-host-copilotcli/session-1');
	const warning: ISessionPolicyHelperFailure = { level: 'warning', failureMode: 'ignore', previousPolicyRetained: true, helpUrl: 'https://docs.github.com/policy-helper' };
	const error: ISessionPolicyHelperFailure = { level: 'error', failureMode: 'failClosed', previousPolicyRetained: false };

	function setup(enabled: boolean, initial: ISessionPolicyHelperFailure | undefined) {
		const notificationService = new TestNotificationService();
		const configurationService = new TestConfigurationService({ [PolicyHelperNoticeEnabledSettingId]: enabled });
		const contribution = store.add(new AgentHostPolicyHelperNotification(notificationService, configurationService));
		const subscription = store.add(new TestSessionSubscription(createState(initial)));
		store.add(contribution.trackSession(sessionResource, subscription));
		return { notificationService, configurationService, subscription };
	}

	function snapshot(notificationService: TestNotificationService) {
		return [...notificationService.notifications.values()].map(notification => ({
			severity: notification.severity,
			message: notification.message,
			description: typeof notification.description === 'string' ? notification.description : notification.description?.value,
			actions: notification.actions.map(action => action.label),
			dismissible: notification.dismissible,
			sessionResources: notification.sessionResources?.map(resource => resource.toString()),
		}));
	}

	test('shows a warning for an ignored failure', () => {
		const { notificationService } = setup(true, warning);
		assert.deepStrictEqual(snapshot(notificationService), [{
			severity: ChatInputNotificationSeverity.Warning,
			message: 'Warning',
			description: 'Managed policy could not be refreshed. Continuing with the current setup.',
			actions: ['Learn More'],
			dismissible: false,
			sessionResources: [sessionResource.toString()],
		}]);
	});

	test('shows an error for a fail-closed failure', () => {
		const { notificationService } = setup(true, error);
		assert.deepStrictEqual(snapshot(notificationService), [{
			severity: ChatInputNotificationSeverity.Error,
			message: 'Managed policy could not be determined',
			description: 'Customization is locked until the policy helper succeeds.',
			actions: [],
			dismissible: false,
			sessionResources: [sessionResource.toString()],
		}]);
	});

	test('clears the notice when the next state has no failure', () => {
		const { notificationService, subscription } = setup(true, error);
		subscription.setValue(createState(undefined));
		assert.deepStrictEqual(snapshot(notificationService), []);
	});

	test('follows the feature flag', () => {
		const { notificationService, configurationService } = setup(false, warning);
		const hidden = snapshot(notificationService).length;
		configurationService.setUserConfiguration(PolicyHelperNoticeEnabledSettingId, true);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([PolicyHelperNoticeEnabledSettingId]),
			change: { keys: [PolicyHelperNoticeEnabledSettingId], overrides: [] },
			affectsConfiguration: key => key === PolicyHelperNoticeEnabledSettingId,
		});
		assert.deepStrictEqual({ hidden, shown: snapshot(notificationService).length }, { hidden: 0, shown: 1 });
	});
});

class TestNotificationService implements IChatInputNotificationService {
	declare readonly _serviceBrand: undefined;
	readonly onDidChange = Event.None;
	readonly onDidDismiss = Event.None;
	readonly notifications = new Map<string, IChatInputNotification>();
	setNotification(notification: IChatInputNotification): void {
		this.notifications.set(notification.id, notification);
	}
	deleteNotification(id: string): void {
		this.notifications.delete(id);
	}
	dismissNotification(): void { }
	getActiveNotification(): IChatInputNotification | undefined {
		return this.notifications.values().next().value;
	}
	refresh(): void { }
	handleMessageSent(): void { }
	announceRendered(): void { }
}

class TestSessionSubscription implements IAgentSubscription<SessionState> {
	private readonly _onDidChange = new Emitter<SessionState>();
	readonly onDidChange = this._onDidChange.event;
	readonly onDidError = Event.None;
	readonly onWillApplyAction = Event.None;
	readonly onDidApplyAction = Event.None;
	private _value: SessionState;
	get value(): SessionState { return this._value; }
	get verifiedValue(): SessionState { return this._value; }
	constructor(value: SessionState) { this._value = value; }
	setValue(value: SessionState): void {
		this._value = value;
		this._onDidChange.fire(value);
	}
	dispose(): void {
		this._onDidChange.dispose();
	}
}

function createState(failure: ISessionPolicyHelperFailure | undefined): SessionState {
	return {
		...createSessionState({
			resource: 'ahp-session://copilotcli/session-1',
			provider: 'copilotcli',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
		}),
		_meta: withSessionPolicyHelperFailure(undefined, failure),
	};
}

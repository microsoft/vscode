/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { withSessionPolicyHelperDiagnosticsRevision, type IPolicyHelperDiagnostic } from '../../../../../../platform/agentHost/common/meta/agentPolicyHelperDiagnosticsMeta.js';
import { withSessionPolicyHelperFailure, type ISessionPolicyHelperFailure } from '../../../../../../platform/agentHost/common/meta/agentPolicyHelperFailureMeta.js';
import { type IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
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

	const backendSession = URI.parse('ahp-session://copilotcli/session-1');

	function setup(enabled: boolean, initial: ISessionPolicyHelperFailure | undefined, diagnosticsRevision?: string, agentHostService = new TestAgentHostService()) {
		const notificationService = new TestNotificationService();
		const configurationService = new TestConfigurationService({ [PolicyHelperNoticeEnabledSettingId]: enabled });
		const contribution = store.add(new AgentHostPolicyHelperNotification(notificationService, configurationService, agentHostService as unknown as IAgentHostService));
		const subscription = store.add(new TestSessionSubscription(createState(initial, diagnosticsRevision)));
		store.add(contribution.trackSession(sessionResource, backendSession, subscription));
		return { notificationService, configurationService, subscription, agentHostService };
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

	test('shows a warning diagnostic with its remediation and link', async () => {
		const agentHostService = new TestAgentHostService();
		agentHostService.result = [{ code: 'proxy', severity: 'warning', message: 'Proxy is not set.', remediation: 'Ask IT to set it.', helpLink: { url: 'https://contoso.com/proxy', label: 'Proxy Docs' } }];
		const { notificationService } = setup(true, undefined, 'rev-1', agentHostService);
		await agentHostService.settled();
		assert.deepStrictEqual({ calls: agentHostService.calls, notices: snapshot(notificationService) }, {
			calls: [['copilotcli', backendSession.toString()]],
			notices: [{
				severity: ChatInputNotificationSeverity.Warning,
				message: 'Proxy is not set.',
				description: 'Ask IT to set it.',
				actions: ['Proxy Docs'],
				dismissible: false,
				sessionResources: [sessionResource.toString()],
			}],
		});
	});

	test('shows info diagnostics as one notice and drops unsafe links', async () => {
		const agentHostService = new TestAgentHostService();
		agentHostService.result = [
			{ code: 'a', severity: 'info', message: 'First.', helpLink: { url: 'http://contoso.com/a' } },
			{ code: 'b', severity: 'info', message: 'Second.', remediation: 'Do this.', helpLink: { url: 'https://contoso.com/b' } },
		];
		const { notificationService } = setup(true, undefined, 'rev-1', agentHostService);
		await agentHostService.settled();
		assert.deepStrictEqual(snapshot(notificationService), [{
			severity: ChatInputNotificationSeverity.Info,
			message: 'Managed policy reported 2 messages',
			description: 'First.\nSecond. Do this.',
			actions: ['Learn More'],
			dismissible: false,
			sessionResources: [sessionResource.toString()],
		}]);
	});

	test('keeps the failure and diagnostics notices separate, and clears diagnostics when the marker goes away', async () => {
		const agentHostService = new TestAgentHostService();
		agentHostService.result = [{ code: 'a', severity: 'warning', message: 'Check proxy.' }];
		const { notificationService, subscription } = setup(true, error, 'rev-1', agentHostService);
		await agentHostService.settled();
		const both = snapshot(notificationService).map(notice => notice.severity);
		subscription.setValue(createState(undefined, undefined));
		assert.deepStrictEqual({ both, after: snapshot(notificationService) }, {
			both: [ChatInputNotificationSeverity.Error, ChatInputNotificationSeverity.Warning],
			after: [],
		});
	});

	test('ignores a fetch that a newer marker replaced', async () => {
		const agentHostService = new TestAgentHostService();
		agentHostService.result = [{ code: 'old', severity: 'warning', message: 'Old.' }];
		const { notificationService, subscription } = setup(true, undefined, 'rev-1', agentHostService);
		agentHostService.result = [{ code: 'new', severity: 'info', message: 'New.' }];
		subscription.setValue(createState(undefined, 'rev-2'));
		await agentHostService.settled();
		assert.deepStrictEqual(snapshot(notificationService).map(notice => notice.message), ['New.']);
	});
});

class TestAgentHostService {
	result: readonly IPolicyHelperDiagnostic[] | undefined;
	readonly calls: [string, string][] = [];
	private readonly _pending: Promise<unknown>[] = [];
	getPolicyHelperDiagnostics(provider: string, session: URI): Promise<readonly IPolicyHelperDiagnostic[] | undefined> {
		this.calls.push([provider, session.toString()]);
		const result = this.result;
		const promise = Promise.resolve().then(() => result);
		this._pending.push(promise);
		return promise;
	}
	async settled(): Promise<void> {
		await Promise.all(this._pending);
		await Promise.resolve();
	}
}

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

function createState(failure: ISessionPolicyHelperFailure | undefined, diagnosticsRevision?: string): SessionState {
	return {
		...createSessionState({
			resource: 'ahp-session://copilotcli/session-1',
			provider: 'copilotcli',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
		}),
		_meta: withSessionPolicyHelperDiagnosticsRevision(withSessionPolicyHelperFailure(undefined, failure), diagnosticsRevision),
	};
}

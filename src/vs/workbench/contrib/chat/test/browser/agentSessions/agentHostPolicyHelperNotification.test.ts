/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { type IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { withSessionPolicyHelperRevision, type IPolicyHelperState } from '../../../../../../platform/agentHost/common/meta/agentPolicyHelperMeta.js';
import { type IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { createSessionState, SessionStatus, type SessionState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService, TestExperimentConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { AgentHostPolicyHelperNotification } from '../../../browser/agentSessions/agentHost/agentHostPolicyHelperNotification.js';
import { PolicyHelperNoticeEnabledSettingId } from '../../../browser/copilotPolicyHelperConfiguration.js';
import { ChatInputNotificationActionKind, ChatInputNotificationSeverity, IChatInputNotificationService } from '../../../browser/widget/input/chatInputNotificationService.js';

suite('AgentHostPolicyHelperNotification', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const sessionResource = URI.parse('vscode-chat-session://agent-host-copilotcli/session-1');
	const backendSession = URI.parse('ahp-session://copilotcli/session-1');

	function createNotificationService(): IChatInputNotificationService {
		const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IChatInputNotificationService)?.[1];
		assert.ok(descriptor);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILogService, new NullLogService());
		const service = instantiationService.createInstance(descriptor);
		return store.add(service as IChatInputNotificationService & IDisposable);
	}

	function setup(enabled: boolean | undefined, revision?: string, agentHostService = new TestAgentHostService(), userSettings?: Record<string, unknown>) {
		const notificationService = createNotificationService();
		const configurationService = new TestExperimentConfigurationService(enabled === undefined ? {} : { [PolicyHelperNoticeEnabledSettingId]: enabled }, userSettings);
		const telemetryService = new TestExperimentTriggerTelemetryService();
		const contribution = store.add(new AgentHostPolicyHelperNotification(notificationService, configurationService, agentHostService as unknown as IAgentHostService, telemetryService));
		const subscription = store.add(new TestSessionSubscription(createState(revision)));
		const tracking = store.add(contribution.trackSession(sessionResource, backendSession, subscription));
		return { notificationService, configurationService, telemetryService, contribution, subscription, tracking, agentHostService };
	}

	function setEnabled(configurationService: TestConfigurationService, enabled: boolean): void {
		configurationService.setUserConfiguration(PolicyHelperNoticeEnabledSettingId, enabled);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([PolicyHelperNoticeEnabledSettingId]),
			change: { keys: [PolicyHelperNoticeEnabledSettingId], overrides: [] },
			affectsConfiguration: key => key === PolicyHelperNoticeEnabledSettingId,
		});
	}

	function invokeActionCommand(action: { commandId?: string; commandArgs?: unknown[] } | undefined): unknown {
		assert.ok(action?.commandId);
		const command = CommandsRegistry.getCommand(action.commandId);
		assert.ok(command);
		const instantiationService = store.add(new TestInstantiationService());
		return instantiationService.invokeFunction(command.handler, ...(action.commandArgs ?? []));
	}

	function snapshot(notificationService: IChatInputNotificationService) {
		const active = notificationService.getActiveNotification();
		if (!active) {
			return undefined;
		}
		return {
			severity: active.severity,
			message: active.message,
			ariaMessage: active.ariaMessage,
			description: typeof active.description === 'string' ? active.description : active.description?.value,
			actions: active.actions.map(action => ({
				label: action.label,
				ariaLabel: action.ariaLabel,
				tooltip: action.tooltip,
				keepOpen: action.keepOpen,
				primary: action.primary,
				outlined: action.outlined,
				disabled: action.disabled,
				commandId: action.kind === ChatInputNotificationActionKind.Command ? action.commandId : undefined,
				commandArgs: action.kind === ChatInputNotificationActionKind.Command ? action.commandArgs : undefined,
			})),
			dismissible: active.dismissible,
			autoDismissOnMessage: active.autoDismissOnMessage,
			sessionResources: active.sessionResources?.map(resource => resource.toString()),
		};
	}

	test('shows a warning for an ignored failure by default and preserves percent-encoded HTTPS URLs', async () => {
		const encodedUrl = 'https://docs.github.com/managed/a%2Fb?context=a%26b%3Dc';
		const agentHostService = new TestAgentHostService();
		agentHostService.result = { failure: { level: 'warning', helpUrl: encodedUrl }, diagnostics: [], canRecheck: false };
		const { notificationService } = setup(undefined, 'rev-1', agentHostService);
		await agentHostService.settled();
		assert.deepStrictEqual(snapshot(notificationService), {
			severity: ChatInputNotificationSeverity.Warning,
			message: 'Warning',
			ariaMessage: undefined,
			description: 'Managed policy could not be refreshed. Continuing with the current setup.',
			actions: [{
				label: 'Learn More',
				ariaLabel: undefined,
				tooltip: encodedUrl,
				keepOpen: true,
				primary: undefined,
				outlined: undefined,
				disabled: undefined,
				commandId: 'vscode.open',
				commandArgs: [encodedUrl],
			}],
			dismissible: false,
			autoDismissOnMessage: false,
			sessionResources: [sessionResource.toString()],
		});
	});

	test('shows an error for a fail-closed failure and clears when the revision disappears', async () => {
		const agentHostService = new TestAgentHostService();
		agentHostService.result = { failure: { level: 'error' }, diagnostics: [], canRecheck: false };
		const { notificationService, subscription } = setup(true, 'rev-1', agentHostService);
		await agentHostService.settled();
		const shown = snapshot(notificationService);
		subscription.setValue(createState(undefined));
		assert.deepStrictEqual({ shown, cleared: snapshot(notificationService) }, {
			shown: {
				severity: ChatInputNotificationSeverity.Error,
				message: 'Managed policy could not be determined',
				ariaMessage: undefined,
				description: 'Customization is locked until managed policy can be confirmed.',
				actions: [],
				dismissible: false,
				autoDismissOnMessage: false,
				sessionResources: [sessionResource.toString()],
			},
			cleared: undefined,
		});
	});

	test('defers IPC while disabled, logs experiment trigger only for unconfigured users in both arms, and clears on disable', async () => {
		const agentHostService = new TestAgentHostService();
		agentHostService.result = { failure: { level: 'warning' }, diagnostics: [], canRecheck: false };
		const { notificationService, configurationService, telemetryService } = setup(false, 'rev-1', agentHostService);
		await agentHostService.settled();
		const whileDisabled = {
			calls: agentHostService.calls.length,
			notice: snapshot(notificationService),
			triggers: telemetryService.triggers,
		};

		setEnabled(configurationService, true);
		await agentHostService.settled();
		const afterEnable = {
			calls: agentHostService.calls.length,
			severity: snapshot(notificationService)?.severity,
		};

		setEnabled(configurationService, false);

		const enabledArm = setup(true, 'rev-1', new TestAgentHostService());
		const userOverrideEnabled = setup(false, 'rev-1', new TestAgentHostService(), { [PolicyHelperNoticeEnabledSettingId]: true });
		const userOverrideDisabled = setup(true, 'rev-1', new TestAgentHostService(), { [PolicyHelperNoticeEnabledSettingId]: false });
		await Promise.all([enabledArm.agentHostService.settled(), userOverrideEnabled.agentHostService.settled(), userOverrideDisabled.agentHostService.settled()]);

		assert.deepStrictEqual({
			whileDisabled,
			afterEnable,
			afterDisable: snapshot(notificationService),
			enabledArmTriggers: enabledArm.telemetryService.triggers,
			userOverrideEnabledTriggers: userOverrideEnabled.telemetryService.triggers,
			userOverrideDisabledTriggers: userOverrideDisabled.telemetryService.triggers,
		}, {
			whileDisabled: { calls: 0, notice: undefined, triggers: [`config.${PolicyHelperNoticeEnabledSettingId}`] },
			afterEnable: { calls: 1, severity: ChatInputNotificationSeverity.Warning },
			afterDisable: undefined,
			enabledArmTriggers: [`config.${PolicyHelperNoticeEnabledSettingId}`],
			userOverrideEnabledTriggers: [],
			userOverrideDisabledTriggers: [],
		});
	});

	test('escapes codicons in diagnostic labels, formats multiple diagnostics with middle dots, and disambiguates capped links', async () => {
		const agentHostService = new TestAgentHostService();
		agentHostService.result = {
			diagnostics: [
				{ code: 'a', severity: 'info', message: 'First.', helpLink: { url: 'http://contoso.com/a', label: 'Unsafe' } },
				{ code: 'b', severity: 'warning', message: 'Second.', remediation: 'Do this.', helpLink: { url: 'https://contoso.com/b', label: '$(shield) Docs' } },
				{ code: 'c', severity: 'info', message: 'Third.', helpLink: { url: 'https://contoso.com/c' } },
				{ code: 'd', severity: 'info', message: 'Fourth.', helpLink: { url: 'https://contoso.com/c' } },
				{ code: 'e', severity: 'info', message: 'Fifth.', helpLink: { url: 'https://contoso.com/e' } },
				{ code: 'f', severity: 'info', message: 'Sixth.', helpLink: { url: 'https://example.org/f' } },
			],
			canRecheck: false,
		};
		const { notificationService } = setup(true, 'rev-1', agentHostService);
		await agentHostService.settled();
		assert.deepStrictEqual(snapshot(notificationService), {
			severity: ChatInputNotificationSeverity.Warning,
			message: 'Managed policy reported 6 messages',
			ariaMessage: undefined,
			description: 'First. \u00b7 Second. Do this. \u00b7 Third. \u00b7 Fourth. \u00b7 Fifth. \u00b7 Sixth.',
			actions: [
				{
					label: '\\$(shield) Docs',
					ariaLabel: '$(shield) Docs',
					tooltip: 'https://contoso.com/b',
					keepOpen: true,
					primary: false,
					outlined: true,
					disabled: undefined,
					commandId: 'vscode.open',
					commandArgs: ['https://contoso.com/b'],
				},
				{
					label: 'Learn More (contoso.com) (1)',
					ariaLabel: undefined,
					tooltip: 'https://contoso.com/c',
					keepOpen: true,
					primary: false,
					outlined: true,
					disabled: undefined,
					commandId: 'vscode.open',
					commandArgs: ['https://contoso.com/c'],
				},
				{
					label: 'Learn More (contoso.com) (2)',
					ariaLabel: undefined,
					tooltip: 'https://contoso.com/e',
					keepOpen: true,
					primary: false,
					outlined: true,
					disabled: undefined,
					commandId: 'vscode.open',
					commandArgs: ['https://contoso.com/e'],
				},
			],
			dismissible: true,
			autoDismissOnMessage: false,
			sessionResources: [sessionResource.toString()],
		});
	});

	test('allows dismissing diagnostics-only notices and re-shows them when a new revision arrives', async () => {
		const agentHostService = new TestAgentHostService();
		agentHostService.result = {
			diagnostics: [{ code: 'a', severity: 'info', message: 'First notice.' }],
			canRecheck: false,
		};
		const { notificationService, subscription } = setup(true, 'rev-1', agentHostService);
		await agentHostService.settled();
		const initial = notificationService.getActiveNotification();
		assert.ok(initial);

		// Dismissing hides the notice, and unrelated same-revision updates keep it dismissed.
		notificationService.dismissNotification(initial.id, initial);
		const afterDismiss = snapshot(notificationService);
		subscription.setValue(createState('rev-1', 'Updated title'));
		await agentHostService.settled();
		const afterSameRevisionUpdate = snapshot(notificationService);

		// A new policy revision replaces the notification and re-shows it as dismissible.
		agentHostService.result = {
			diagnostics: [{ code: 'b', severity: 'warning', message: 'Updated notice.' }],
			canRecheck: false,
		};
		subscription.setValue(createState('rev-2'));
		await agentHostService.settled();
		const afterNewRevision = snapshot(notificationService);

		assert.deepStrictEqual({
			initialDismissible: initial.dismissible,
			initialAutoDismissOnMessage: initial.autoDismissOnMessage,
			afterDismiss,
			afterSameRevisionUpdate,
			afterNewRevisionMessage: afterNewRevision?.message,
			afterNewRevisionSeverity: afterNewRevision?.severity,
			afterNewRevisionDismissible: afterNewRevision?.dismissible,
			afterNewRevisionAutoDismissOnMessage: afterNewRevision?.autoDismissOnMessage,
		}, {
			initialDismissible: true,
			initialAutoDismissOnMessage: false,
			afterDismiss: undefined,
			afterSameRevisionUpdate: undefined,
			afterNewRevisionMessage: 'Updated notice.',
			afterNewRevisionSeverity: ChatInputNotificationSeverity.Warning,
			afterNewRevisionDismissible: true,
			afterNewRevisionAutoDismissOnMessage: false,
		});
	});

	test('combines failure and diagnostics in one notice without shadowing and does not re-insert on unrelated state changes', async () => {
		const agentHostService = new TestAgentHostService();
		agentHostService.result = {
			failure: { level: 'warning', helpUrl: 'https://contoso.com/fail' },
			diagnostics: [{ code: 'a', severity: 'warning', message: 'Check proxy.', helpLink: { url: 'https://contoso.com/proxy', label: 'Proxy Docs' } }],
			canRecheck: false,
		};
		const { notificationService, subscription } = setup(true, 'rev-1', agentHostService);
		await agentHostService.settled();
		const combined = snapshot(notificationService);

		// A newer sibling warning notice stays on top across unrelated session state updates with the same revision.
		notificationService.setNotification({
			id: 'sibling.warning',
			severity: ChatInputNotificationSeverity.Warning,
			message: 'Sandbox warning',
			description: undefined,
			actions: [],
			dismissible: true,
			autoDismissOnMessage: false,
			sessionResources: [sessionResource],
		});
		subscription.setValue(createState('rev-1', 'Updated title'));
		await agentHostService.settled();

		assert.deepStrictEqual({
			combinedMessage: combined?.message,
			combinedDescription: combined?.description,
			combinedActions: combined?.actions.map(action => action.label),
			combinedDismissible: combined?.dismissible,
			activeAfterUnrelatedUpdate: notificationService.getActiveNotification()?.id,
			fetchCount: agentHostService.calls.length,
		}, {
			combinedMessage: 'Warning',
			combinedDescription: 'Managed policy could not be refreshed. Continuing with the current setup. \u00b7 Check proxy.',
			combinedActions: ['Learn More', 'Proxy Docs'],
			combinedDismissible: false,
			activeAfterUnrelatedUpdate: 'sibling.warning',
			fetchCount: 1,
		});
	});

	test('wires capability-gated Recheck Policy button with in-flight disabling, dismissal preservation, and error recovery', async () => {
		const agentHostService = new TestAgentHostService();
		agentHostService.result = {
			failure: { level: 'warning', helpUrl: 'https://contoso.com/help' },
			diagnostics: [],
			canRecheck: true,
		};
		const { notificationService, subscription } = setup(true, 'rev-1', agentHostService);
		await agentHostService.settled();
		const failureActions = snapshot(notificationService)?.actions;
		const recheckFailureAction = failureActions?.find(action => action.label === 'Recheck Policy');

		// Invoke Recheck on failure notice: button disables in place, duplicate clicks are ignored, and RPC errors re-enable without clearing.
		const failingRecheck = new DeferredPromise<IPolicyHelperState | undefined>();
		agentHostService.nextRecheckPromise = failingRecheck.p;
		const firstRun = invokeActionCommand(recheckFailureAction);
		const duplicateRun = invokeActionCommand(recheckFailureAction);
		const whileRechecking = snapshot(notificationService)?.actions.find(action => action.label === 'Recheck Policy')?.disabled;
		failingRecheck.error(new Error('recheck failed'));
		await Promise.all([firstRun, duplicateRun]);
		const recheckCallsAfterError = agentHostService.recheckCalls.length;
		const afterErrorFailure = snapshot(notificationService);

		// Diagnostics-only notice with canRecheck: true shows Recheck Policy alongside secondary help link;
		// dismissing mid-recheck stays dismissed when state is unchanged.
		agentHostService.result = {
			diagnostics: [{ code: 'proxy', severity: 'warning', message: 'Check proxy.', helpLink: { url: 'https://contoso.com/proxy' } }],
			canRecheck: true,
		};
		subscription.setValue(createState('rev-2'));
		await agentHostService.settled();
		const diagActions = snapshot(notificationService)?.actions;
		const recheckDiagAction = diagActions?.find(action => action.label === 'Recheck Policy');

		const unchangedRecheck = new DeferredPromise<IPolicyHelperState | undefined>();
		agentHostService.nextRecheckPromise = unchangedRecheck.p;
		const diagRecheckRun = invokeActionCommand(recheckDiagAction);
		const inFlightDiagNotification = notificationService.getActiveNotification();
		assert.ok(inFlightDiagNotification);
		notificationService.dismissNotification(inFlightDiagNotification.id, inFlightDiagNotification);
		unchangedRecheck.complete(agentHostService.result);
		await diagRecheckRun;
		const afterDismissedUnchangedRecheck = snapshot(notificationService);

		// A subsequent revision change re-shows the diagnostics notice.
		agentHostService.result = {
			diagnostics: [{ code: 'proxy', severity: 'info', message: 'Proxy updated.' }],
			canRecheck: false,
		};
		subscription.setValue(createState('rev-3'));
		await agentHostService.settled();
		const afterNewRev = snapshot(notificationService);

		assert.deepStrictEqual({
			failureActionShapes: failureActions?.map(action => ({ label: action.label, primary: action.primary, outlined: action.outlined, keepOpen: action.keepOpen, disabled: action.disabled })),
			whileRechecking,
			recheckCallsAfterError,
			afterErrorMessage: afterErrorFailure?.message,
			afterErrorRecheckDisabled: afterErrorFailure?.actions.find(action => action.label === 'Recheck Policy')?.disabled,
			diagActionShapes: diagActions?.map(action => ({ label: action.label, primary: action.primary, outlined: action.outlined, keepOpen: action.keepOpen, disabled: action.disabled })),
			afterDismissedUnchangedRecheck,
			afterNewRevMessage: afterNewRev?.message,
			afterNewRevActions: afterNewRev?.actions,
		}, {
			failureActionShapes: [
				{ label: 'Learn More', primary: false, outlined: true, keepOpen: true, disabled: undefined },
				{ label: 'Recheck Policy', primary: true, outlined: undefined, keepOpen: true, disabled: false },
			],
			whileRechecking: true,
			recheckCallsAfterError: 1,
			afterErrorMessage: 'Warning',
			afterErrorRecheckDisabled: false,
			diagActionShapes: [
				{ label: 'Learn More', primary: false, outlined: true, keepOpen: true, disabled: undefined },
				{ label: 'Recheck Policy', primary: true, outlined: undefined, keepOpen: true, disabled: false },
			],
			afterDismissedUnchangedRecheck: undefined,
			afterNewRevMessage: 'Proxy updated.',
			afterNewRevActions: [],
		});
	});

	test('ignores stale fetches, retries transient IPC rejections, clears on onDidError, and handles tracker replacement cleanly', async () => {
		const firstFetch = new DeferredPromise<IPolicyHelperState | undefined>();
		const agentHostService = new TestAgentHostService();
		agentHostService.nextPromise = firstFetch.p;
		const { notificationService, contribution, subscription, tracking } = setup(true, 'rev-1', agentHostService);

		// Supersede rev-1 with rev-2 before rev-1 resolves.
		agentHostService.result = { diagnostics: [{ code: 'new', severity: 'info', message: 'New.' }], canRecheck: false };
		subscription.setValue(createState('rev-2'));
		firstFetch.complete({ diagnostics: [{ code: 'old', severity: 'warning', message: 'Old.' }], canRecheck: false });
		await agentHostService.settled();
		const afterSupersede = snapshot(notificationService)?.message;

		// A replacement tracker with no revision clears the prior notice; disposing it restores the active notice.
		const duplicateSub = store.add(new TestSessionSubscription(createState(undefined)));
		const duplicateTracking = contribution.trackSession(sessionResource, backendSession, duplicateSub);
		const whileEmptyReplacementActive = snapshot(notificationService);
		duplicateTracking.dispose();
		const afterDuplicateDispose = snapshot(notificationService)?.message;

		// Disposing an older superseded tracker does not re-fetch or displace a newer sibling warning.
		const replacementSub = store.add(new TestSessionSubscription(createState('rev-2')));
		const replacementTracking = store.add(contribution.trackSession(sessionResource, backendSession, replacementSub));
		await agentHostService.settled();
		const fetchCountBeforeOlderDispose = agentHostService.calls.length;
		tracking.dispose();
		await agentHostService.settled();
		const fetchCountAfterOlderDispose = agentHostService.calls.length;

		// Transient IPC rejection clears without caching empty state, so the next snapshot with the same revision retries.
		agentHostService.shouldReject = true;
		replacementSub.setValue(createState('rev-3'));
		await agentHostService.settled();
		const afterReject = snapshot(notificationService);

		agentHostService.shouldReject = false;
		agentHostService.result = { failure: { level: 'error' }, diagnostics: [], canRecheck: false };
		replacementSub.setValue(createState('rev-3', 'Reconnected'));
		await agentHostService.settled();
		const afterRetry = snapshot(notificationService)?.severity;

		// Subscription onDidError clears an actively rendered notice.
		replacementSub.setError(new Error('disconnected'));
		const afterError = snapshot(notificationService);

		// Subscription onDidError while a fetch is pending prevents the late fetch from rendering.
		const pendingFetch = new DeferredPromise<IPolicyHelperState | undefined>();
		agentHostService.nextPromise = pendingFetch.p;
		replacementSub.setValue(createState('rev-4'));
		replacementSub.setError(new Error('disconnected again'));
		pendingFetch.complete({ failure: { level: 'error' }, diagnostics: [], canRecheck: false });
		await agentHostService.settled();
		replacementTracking.dispose();

		assert.deepStrictEqual({
			afterSupersede,
			whileEmptyReplacementActive,
			afterDuplicateDispose,
			noDuplicateFetchOnOlderDispose: fetchCountAfterOlderDispose === fetchCountBeforeOlderDispose,
			afterReject,
			afterRetry,
			afterError,
			afterPendingError: snapshot(notificationService),
		}, {
			afterSupersede: 'New.',
			whileEmptyReplacementActive: undefined,
			afterDuplicateDispose: 'New.',
			noDuplicateFetchOnOlderDispose: true,
			afterReject: undefined,
			afterRetry: ChatInputNotificationSeverity.Error,
			afterError: undefined,
			afterPendingError: undefined,
		});
	});

	test('ignores a stale IPC rejection after same-revision reconnect succeeds', async () => {
		const staleFetch = new DeferredPromise<IPolicyHelperState | undefined>();
		const agentHostService = new TestAgentHostService();
		agentHostService.nextPromise = staleFetch.p;
		const { notificationService, subscription } = setup(true, 'rev-1', agentHostService);

		// Subscription errors while the initial fetch is in flight, then reconnects with the same revision.
		subscription.setError(new Error('disconnected'));
		agentHostService.result = { failure: { level: 'error' }, diagnostics: [], canRecheck: false };
		subscription.setValue(createState('rev-1', 'Reconnected'));

		// Wait only for the replacement fetch to settle and render.
		await Promise.resolve();
		await Promise.resolve();
		const afterReconnect = snapshot(notificationService);

		// The earlier overlapping fetch now rejects; it must not delete the recovered notice.
		staleFetch.error(new Error('stale ipc failure'));
		await agentHostService.settled();

		assert.deepStrictEqual({
			afterReconnectSeverity: afterReconnect?.severity,
			afterStaleRejectSeverity: snapshot(notificationService)?.severity,
			fetchCount: agentHostService.calls.length,
		}, {
			afterReconnectSeverity: ChatInputNotificationSeverity.Error,
			afterStaleRejectSeverity: ChatInputNotificationSeverity.Error,
			fetchCount: 2,
		});
	});
});

class TestAgentHostService {
	result: IPolicyHelperState | undefined;
	nextPromise: Promise<IPolicyHelperState | undefined> | undefined;
	nextRecheckPromise: Promise<IPolicyHelperState | undefined> | undefined;
	shouldReject = false;
	readonly calls: [string, string][] = [];
	readonly recheckCalls: [string, string][] = [];
	private readonly _pending: Promise<unknown>[] = [];
	getPolicyHelperState(provider: string, session: URI): Promise<IPolicyHelperState | undefined> {
		this.calls.push([provider, session.toString()]);
		if (this.nextPromise) {
			const pending = this.nextPromise;
			this.nextPromise = undefined;
			this._pending.push(pending.catch(() => undefined));
			return pending;
		}
		const reject = this.shouldReject;
		const result = this.result;
		const promise = Promise.resolve().then(() => {
			if (reject) {
				throw new Error('ipc failed');
			}
			return result;
		});
		this._pending.push(promise.catch(() => undefined));
		return promise;
	}
	recheckPolicyHelper(provider: string, session: URI): Promise<IPolicyHelperState | undefined> {
		this.recheckCalls.push([provider, session.toString()]);
		if (this.nextRecheckPromise) {
			const pending = this.nextRecheckPromise;
			this.nextRecheckPromise = undefined;
			this._pending.push(pending.catch(() => undefined));
			return pending;
		}
		const result = this.result;
		const promise = Promise.resolve().then(() => result);
		this._pending.push(promise.catch(() => undefined));
		return promise;
	}
	async settled(): Promise<void> {
		await Promise.all(this._pending);
		await Promise.resolve();
	}
}

class TestSessionSubscription implements IAgentSubscription<SessionState> {
	private readonly _onDidChange = new Emitter<SessionState>();
	private readonly _onDidError = new Emitter<Error>();
	readonly onDidChange = this._onDidChange.event;
	readonly onDidError = this._onDidError.event;
	readonly onWillApplyAction = Event.None;
	readonly onDidApplyAction = Event.None;
	private _value: SessionState | Error;
	get value(): SessionState { return this._value as SessionState; }
	get verifiedValue(): SessionState { return this._value as SessionState; }
	constructor(value: SessionState) { this._value = value; }
	setValue(value: SessionState): void {
		this._value = value;
		this._onDidChange.fire(value);
	}
	setError(error: Error): void {
		this._value = error;
		this._onDidError.fire(error);
	}
	dispose(): void {
		this._onDidChange.dispose();
		this._onDidError.dispose();
	}
}

function createState(revision?: string, title = 'Session'): SessionState {
	return {
		...createSessionState({
			resource: 'ahp-session://copilotcli/session-1',
			provider: 'copilotcli',
			title,
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
		}),
		_meta: withSessionPolicyHelperRevision(undefined, revision),
	};
}

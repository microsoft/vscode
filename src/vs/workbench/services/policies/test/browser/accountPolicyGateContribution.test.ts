/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { IDefaultAccount } from '../../../../../base/common/defaultAccount.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountRefreshOptions, IDefaultAccountService, IManagedSettingsCompatibilityError } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { TestDialogService } from '../../../../../platform/dialogs/test/common/testDialogService.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { NoOpNotification, Severity } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { IOpenerService, OpenOptions } from '../../../../../platform/opener/common/opener.js';
import { COPILOT_COMMUNICATION_SUPPORT_URL_KEY, NullManagedSettingsService } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IManagedSettingsFreshness, ManagedSettingsFreshnessFailure, ManagedSettingsFreshnessState } from '../../../../../platform/policy/common/managedSettingsFreshness.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IChatEntitlementService } from '../../../chat/common/chatEntitlementService.js';
import { AccountPolicyGateContribution } from '../../browser/accountPolicyGateContribution.js';
import { AccountPolicyGateState, AccountPolicyGateUnsatisfiedReason, ChatAccountPolicyGateActiveContext, IAccountPolicyGateInfo, IAccountPolicyGateService } from '../../common/accountPolicyService.js';

class TestAccountPolicyGateService extends mock<IAccountPolicyGateService>() {
	private _gateInfo: IAccountPolicyGateInfo = { state: AccountPolicyGateState.Inactive };
	override get gateInfo(): IAccountPolicyGateInfo { return this._gateInfo; }

	private readonly _onDidChangeGateInfo = new Emitter<IAccountPolicyGateInfo>();
	override readonly onDidChangeGateInfo = this._onDidChangeGateInfo.event;

	constructor(initial?: IAccountPolicyGateInfo) {
		super();
		if (initial) {
			this._gateInfo = initial;
		}
	}

	setGateInfo(info: IAccountPolicyGateInfo): void {
		this._gateInfo = info;
		this._onDidChangeGateInfo.fire(info);
	}

	dispose(): void {
		this._onDidChangeGateInfo.dispose();
	}
}

class TestDefaultAccountService extends mock<IDefaultAccountService>() {
	override currentDefaultAccount: IDefaultAccount | null = null;
	readonly refreshOptions: (IDefaultAccountRefreshOptions | undefined)[] = [];

	private _managedSettingsCompatibilityError: IManagedSettingsCompatibilityError | null = null;
	override get managedSettingsCompatibilityError(): IManagedSettingsCompatibilityError | null { return this._managedSettingsCompatibilityError; }

	private readonly _onDidChangeManagedSettingsCompatibilityError = new Emitter<IManagedSettingsCompatibilityError | null>();
	override readonly onDidChangeManagedSettingsCompatibilityError = this._onDidChangeManagedSettingsCompatibilityError.event;

	setManagedSettingsCompatibilityError(error: IManagedSettingsCompatibilityError | null): void {
		this._managedSettingsCompatibilityError = error;
		this._onDidChangeManagedSettingsCompatibilityError.fire(error);
	}

	override async refresh(options?: IDefaultAccountRefreshOptions): Promise<null> {
		this.refreshOptions.push(options);
		return null;
	}

	dispose(): void {
		this._onDidChangeManagedSettingsCompatibilityError.dispose();
	}
}

class TestChatEntitlementService extends mock<IChatEntitlementService>() {
	readonly forceHiddenValues: boolean[] = [];
	forceHidden: boolean | undefined;

	override setForceHidden(hidden: boolean): void {
		if (this.forceHidden !== hidden) {
			this.forceHidden = hidden;
			this.forceHiddenValues.push(hidden);
		}
	}
}

suite('AccountPolicyGateContribution', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	test('composes account gate and managed settings compatibility into the standard hidden state', async () => {
		const gateService = disposables.add(new TestAccountPolicyGateService());
		const defaultAccountService = disposables.add(new TestDefaultAccountService());
		const chatEntitlementService = new TestChatEntitlementService();
		const contextKeyService = new MockContextKeyService();
		const storageService = disposables.add(new InMemoryStorageService());
		const dialogService = new TestDialogService();
		const promptStub = sinon.stub(dialogService, 'prompt').resolves({});
		const productService = new class extends mock<IProductService>() {
			override readonly nameShort = 'Code';
		}();

		disposables.add(new AccountPolicyGateContribution(
			gateService,
			contextKeyService,
			chatEntitlementService,
			defaultAccountService,
			new NullLogService(),
			new TestNotificationService(),
			dialogService,
			new class extends mock<ICommandService>() { }(),
			new class extends mock<IOpenerService>() { }(),
			productService,
			storageService,
			NullTelemetryService,
			new NullManagedSettingsService(),
			new TestConfigurationService(),
		));

		const states: { context: boolean | undefined; hidden: boolean | undefined }[] = [];
		const captureState = () => states.push({
			context: ChatAccountPolicyGateActiveContext.getValue(contextKeyService),
			hidden: chatEntitlementService.forceHidden,
		});

		captureState();
		defaultAccountService.setManagedSettingsCompatibilityError({
			errorCode: 'client_update_required',
			minimumClientVersion: '1.135.0',
		});
		await Promise.resolve();
		await Promise.resolve();
		captureState();
		defaultAccountService.setManagedSettingsCompatibilityError(null);
		captureState();
		gateService.setGateInfo({
			state: AccountPolicyGateState.Restricted,
			reason: AccountPolicyGateUnsatisfiedReason.OrgNotApproved,
		});
		captureState();
		defaultAccountService.setManagedSettingsCompatibilityError({ errorCode: 'client_update_required' });
		await Promise.resolve();
		await Promise.resolve();
		captureState();
		gateService.setGateInfo({ state: AccountPolicyGateState.Inactive });
		captureState();
		defaultAccountService.setManagedSettingsCompatibilityError(null);
		captureState();

		assert.deepStrictEqual({
			states,
			forceHiddenValues: chatEntitlementService.forceHiddenValues,
			dialogCount: promptStub.callCount,
		}, {
			states: [
				{ context: false, hidden: false },
				{ context: true, hidden: true },
				{ context: false, hidden: false },
				{ context: true, hidden: true },
				{ context: true, hidden: true },
				{ context: true, hidden: true },
				{ context: false, hidden: false },
			],
			forceHiddenValues: [false, true, false, true, false],
			dialogCount: 0,
		});
	});

	test('shows policy resolution notification only after freshness remains pending for five seconds', () => {
		const pendingGateInfo: IAccountPolicyGateInfo = {
			state: AccountPolicyGateState.Restricted,
			reason: AccountPolicyGateUnsatisfiedReason.ManagedSettingsRefresh,
			managedSettingsFreshness: {
				state: ManagedSettingsFreshnessState.Pending,
				source: 'server',
			},
		};
		const store = disposables.add(new DisposableStore());
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const gateService = store.add(new TestAccountPolicyGateService(pendingGateInfo));
			const notificationService = new TestNotificationService();
			const notificationPromptSpy = sinon.spy(notificationService, 'prompt');

			store.add(new AccountPolicyGateContribution(
				gateService,
				new MockContextKeyService(),
				new TestChatEntitlementService(),
				store.add(new TestDefaultAccountService()),
				new NullLogService(),
				notificationService,
				new TestDialogService(),
				new class extends mock<ICommandService>() { }(),
				new class extends mock<IOpenerService>() { }(),
				new class extends mock<IProductService>() { override readonly nameShort = 'Code'; }(),
				store.add(new InMemoryStorageService()),
				NullTelemetryService,
				new NullManagedSettingsService(),
				new TestConfigurationService(),
			));

			assert.strictEqual(notificationPromptSpy.callCount, 0);
			// Advance synchronously so native callbacks cannot use the fake clearTimeout.
			clock.tick(4999);
			assert.strictEqual(notificationPromptSpy.callCount, 0);
			clock.tick(1);
			const pendingNotification = notificationPromptSpy.firstCall;

			gateService.setGateInfo({ state: AccountPolicyGateState.Satisfied });
			gateService.setGateInfo(pendingGateInfo);
			clock.tick(4999);
			gateService.setGateInfo({ state: AccountPolicyGateState.Satisfied });
			clock.tick(1);

			assert.deepStrictEqual({
				callCount: notificationPromptSpy.callCount,
				severity: pendingNotification.args[0],
				message: pendingNotification.args[1],
				actions: pendingNotification.args[2],
				options: pendingNotification.args[3],
			}, {
				callCount: 1,
				severity: Severity.Info,
				message: 'Code is resolving your organization\'s policy. AI features will remain unavailable until this completes.',
				actions: [],
				options: { sticky: true },
			});
		} finally {
			try {
				store.dispose();
			} finally {
				clock.restore();
			}
		}
	});

	test('shows one failure-specific dialog for each blocked freshness episode', async () => {
		const gateService = disposables.add(new TestAccountPolicyGateService());
		const defaultAccountService = disposables.add(new TestDefaultAccountService());
		const dialogService = new TestDialogService();
		const promptStub = sinon.stub(dialogService, 'prompt').resolves({});
		const notificationService = new TestNotificationService();
		const notificationPromptSpy = sinon.spy(notificationService, 'prompt');

		disposables.add(new AccountPolicyGateContribution(
			gateService,
			new MockContextKeyService(),
			new TestChatEntitlementService(),
			defaultAccountService,
			new NullLogService(),
			notificationService,
			dialogService,
			new class extends mock<ICommandService>() { }(),
			new class extends mock<IOpenerService>() { }(),
			new class extends mock<IProductService>() { override readonly nameShort = 'Code'; }(),
			disposables.add(new InMemoryStorageService()),
			NullTelemetryService,
			new NullManagedSettingsService(),
			new TestConfigurationService(),
		));

		const blockedStates = [
			{ state: ManagedSettingsFreshnessState.Blocked, source: 'server', failure: ManagedSettingsFreshnessFailure.NoToken },
			{ state: ManagedSettingsFreshnessState.Blocked, source: 'server', failure: ManagedSettingsFreshnessFailure.NoUrl },
			{ state: ManagedSettingsFreshnessState.Blocked, source: 'server', failure: ManagedSettingsFreshnessFailure.RateLimited },
			{ state: ManagedSettingsFreshnessState.Blocked, source: 'server', failure: ManagedSettingsFreshnessFailure.HttpError, httpStatus: 500 },
			{ state: ManagedSettingsFreshnessState.Blocked, source: 'server', failure: ManagedSettingsFreshnessFailure.Malformed },
			{ state: ManagedSettingsFreshnessState.Blocked, source: 'server', failure: ManagedSettingsFreshnessFailure.Network },
		] satisfies readonly Extract<IManagedSettingsFreshness, { state: ManagedSettingsFreshnessState.Blocked }>[];

		for (const managedSettingsFreshness of blockedStates) {
			const info: IAccountPolicyGateInfo = {
				state: AccountPolicyGateState.Restricted,
				reason: AccountPolicyGateUnsatisfiedReason.ManagedSettingsRefresh,
				managedSettingsFreshness,
			};
			gateService.setGateInfo(info);
			gateService.setGateInfo(info);
			await Promise.resolve();
			await Promise.resolve();
			gateService.setGateInfo({
				state: AccountPolicyGateState.Restricted,
				reason: AccountPolicyGateUnsatisfiedReason.ManagedSettingsRefresh,
				managedSettingsFreshness: {
					state: ManagedSettingsFreshnessState.Pending,
					source: 'server',
				},
			});
			gateService.setGateInfo(info);
			await Promise.resolve();
			await Promise.resolve();
		}

		const retryResult = promptStub.getCall(5).args[0].buttons?.[0].run({});
		gateService.setGateInfo({ state: AccountPolicyGateState.Satisfied });
		gateService.setGateInfo({
			state: AccountPolicyGateState.Restricted,
			reason: AccountPolicyGateUnsatisfiedReason.ManagedSettingsRefresh,
			managedSettingsFreshness: blockedStates[0],
		});
		await Promise.resolve();
		await Promise.resolve();

		assert.deepStrictEqual({
			dialogs: promptStub.getCalls().map(call => ({
				title: call.args[0].title,
				buttons: call.args[0].buttons?.map(button => button.label),
			})),
			notificationCount: notificationPromptSpy.callCount,
			retryOptions: defaultAccountService.refreshOptions,
			retryResult,
		}, {
			dialogs: [
				{
					title: 'Managed Settings Unavailable',
					buttons: ['Sign In'],
				},
				{
					title: 'Managed Settings Unavailable',
					buttons: [],
				},
				{
					title: 'Managed Settings Unavailable',
					buttons: ['Retry'],
				},
				{
					title: 'Managed Settings Unavailable',
					buttons: ['Retry'],
				},
				{
					title: 'Invalid Managed Settings',
					buttons: ['Retry'],
				},
				{
					title: 'Managed Settings Unavailable',
					buttons: ['Retry'],
				},
				{
					title: 'Managed Settings Unavailable',
					buttons: ['Sign In'],
				},
			],
			notificationCount: 0,
			retryOptions: [{ forceRefresh: true, retryManagedSettings: true }],
			retryResult: undefined,
		});
		assert.match(promptStub.getCall(5).args[0].message, /requires Code to refresh managed settings whenever it starts or reloads\.\n\nAn error prevented the required policy/);
	});

	test('offers the organization support page in the approved-account notification when one is configured', () => {
		const restricted: IAccountPolicyGateInfo = { state: AccountPolicyGateState.Restricted, reason: AccountPolicyGateUnsatisfiedReason.OrgNotApproved, approvedOrganizations: ['example-org'] };
		const actionLabels = (supportUrl: string | undefined) => {
			const notificationService = new TestNotificationService();
			const notificationPromptSpy = sinon.spy(notificationService, 'prompt');
			const opened: { target: string; openExternal: boolean | undefined }[] = [];
			const store = disposables.add(new DisposableStore());
			const gateService = store.add(new TestAccountPolicyGateService());
			store.add(new AccountPolicyGateContribution(
				gateService,
				new MockContextKeyService(),
				new TestChatEntitlementService(),
				store.add(new TestDefaultAccountService()),
				new NullLogService(),
				notificationService,
				new TestDialogService(),
				new class extends mock<ICommandService>() { }(),
				new class extends mock<IOpenerService>() {
					override async open(target: string | URI, options?: OpenOptions) { opened.push({ target: target.toString(), openExternal: options?.openExternal }); return true; }
				}(),
				new class extends mock<IProductService>() { override readonly nameShort = 'Code'; }(),
				store.add(new InMemoryStorageService()),
				NullTelemetryService,
				new class extends NullManagedSettingsService {
					override getManagedSettingValue(key: string) { return key === COPILOT_COMMUNICATION_SUPPORT_URL_KEY ? supportUrl : undefined; }
				}(),
				new TestConfigurationService(),
			));
			gateService.setGateInfo(restricted);
			const actions = notificationPromptSpy.firstCall.args[2];
			actions.find(action => action.label === 'Contact Admin')?.run();
			store.dispose();
			return { labels: actions.map(action => action.label), opened };
		};
		assert.deepStrictEqual({
			withoutUrl: actionLabels(undefined),
			invalidUrl: actionLabels('file:///etc/passwd'),
			withUrl: actionLabels('https://example.com/copilot-help'),
		}, {
			withoutUrl: { labels: ['Sign In', 'Learn More'], opened: [] },
			invalidUrl: { labels: ['Sign In', 'Learn More'], opened: [] },
			withUrl: { labels: ['Sign In', 'Contact Admin', 'Learn More'], opened: [{ target: 'https://example.com/copilot-help', openExternal: true }] },
		});
	});

	test('names the linked GitHub account in the approved-account notification and keeps its dismissal for the Microsoft account', () => {
		const restricted: IAccountPolicyGateInfo = { state: AccountPolicyGateState.Restricted, reason: AccountPolicyGateUnsatisfiedReason.OrgNotApproved, approvedOrganizations: ['example-org'] };
		const microsoftAccount: IDefaultAccount = { authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false }, accountName: 'alex@contoso.com', sessionId: 'microsoft-session', enterprise: false };
		const gateService = disposables.add(new TestAccountPolicyGateService());
		const defaultAccountService = disposables.add(new TestDefaultAccountService());
		defaultAccountService.currentDefaultAccount = { ...microsoftAccount, linkedGitHubAccount: { authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, accountName: 'alex_contoso', sessionId: 'github-session', enterprise: false } };
		const notificationService = new TestNotificationService();
		const dismissals: (() => void)[] = [];
		const prompt = sinon.stub(notificationService, 'prompt').callsFake(() => {
			const onDidClose = disposables.add(new Emitter<void>());
			dismissals.push(() => onDidClose.fire());
			return new class extends NoOpNotification {
				override readonly onDidClose = onDidClose.event;
			}();
		});
		disposables.add(new AccountPolicyGateContribution(
			gateService,
			new MockContextKeyService(),
			new TestChatEntitlementService(),
			defaultAccountService,
			new NullLogService(),
			notificationService,
			new TestDialogService(),
			new class extends mock<ICommandService>() { }(),
			new class extends mock<IOpenerService>() { }(),
			new class extends mock<IProductService>() { override readonly nameShort = 'Code'; }(),
			disposables.add(new InMemoryStorageService()),
			NullTelemetryService,
			new NullManagedSettingsService(),
			new TestConfigurationService(),
		));
		gateService.setGateInfo(restricted);
		dismissals[0]();
		// The link goes while the Microsoft account stays: a dismissal keyed by the Microsoft account shows nothing again.
		defaultAccountService.currentDefaultAccount = microsoftAccount;
		gateService.setGateInfo(restricted);

		assert.deepStrictEqual(prompt.getCalls().map(call => call.args[1]), [
			'Your administrator restricts AI features to GitHub accounts in the following organizations: example-org. The account "alex_contoso" is not a member of any of these.',
		]);
	});

	function createRestrictedNotificationFixture(configurationService = new TestConfigurationService(), managedSettingsService = new NullManagedSettingsService()) {
		const gateService = disposables.add(new TestAccountPolicyGateService());
		const notificationService = new TestNotificationService();
		const handles: { closed: boolean; dismiss: () => void }[] = [];
		const prompt = sinon.stub(notificationService, 'prompt').callsFake(() => {
			const onDidClose = disposables.add(new Emitter<void>());
			const state = { closed: false, dismiss: () => onDidClose.fire() };
			handles.push(state);
			return new class extends NoOpNotification {
				override readonly onDidClose = onDidClose.event;
				override close() { state.closed = true; onDidClose.fire(); }
			}();
		});
		disposables.add(new AccountPolicyGateContribution(
			gateService,
			new MockContextKeyService(),
			new TestChatEntitlementService(),
			disposables.add(new TestDefaultAccountService()),
			new NullLogService(),
			notificationService,
			new TestDialogService(),
			new class extends mock<ICommandService>() { }(),
			new class extends mock<IOpenerService>() { }(),
			new class extends mock<IProductService>() { override readonly nameShort = 'Code'; }(),
			disposables.add(new InMemoryStorageService()),
			NullTelemetryService,
			managedSettingsService,
			configurationService,
		));
		const setAIDisabled = async (value: boolean) => {
			await configurationService.setUserConfiguration(ChatAIDisabledSettingId, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([ChatAIDisabledSettingId]),
				change: { keys: [ChatAIDisabledSettingId], overrides: [] },
				affectsConfiguration: key => key === ChatAIDisabledSettingId,
			});
		};
		return { gateService, handles, prompt, setAIDisabled };
	}

	test('refreshes the open notification when the support URL changes, without undoing a dismissal', () => {
		const restricted: IAccountPolicyGateInfo = { state: AccountPolicyGateState.Restricted, reason: AccountPolicyGateUnsatisfiedReason.OrgNotApproved, approvedOrganizations: ['example-org'] };
		let supportUrl: string | undefined;
		const managedSettingsChange = disposables.add(new Emitter<void>());
		const { gateService, handles, prompt } = createRestrictedNotificationFixture(new TestConfigurationService(), new class extends NullManagedSettingsService {
			override readonly onDidChangeManagedSettings = managedSettingsChange.event;
			override getManagedSettingValue(key: string) { return key === COPILOT_COMMUNICATION_SUPPORT_URL_KEY ? supportUrl : undefined; }
		}());
		gateService.setGateInfo(restricted);
		supportUrl = 'https://example.com/copilot-help';
		managedSettingsChange.fire();
		managedSettingsChange.fire();
		handles[1].dismiss();
		supportUrl = 'https://example.com/other-help';
		managedSettingsChange.fire();
		assert.deepStrictEqual({
			labels: prompt.getCalls().map(call => call.args[2].map(choice => choice.label)),
			closed: handles.map(handle => handle.closed),
		}, {
			labels: [['Sign In', 'Learn More'], ['Sign In', 'Contact Admin', 'Learn More']],
			closed: [true, true],
		});
	});

	test('hides the restriction notification without dismissing it while AI features are disabled', async () => {
		const { gateService, handles, setAIDisabled } = createRestrictedNotificationFixture(new TestConfigurationService({ [ChatAIDisabledSettingId]: true }));
		gateService.setGateInfo({ state: AccountPolicyGateState.Restricted, reason: AccountPolicyGateUnsatisfiedReason.OrgNotApproved });
		const whileDisabled = handles.length;
		await setAIDisabled(false);
		const afterEnabling = handles.length;
		await setAIDisabled(true);
		const closedAfterDisabling = handles[0]?.closed;
		await setAIDisabled(false);

		assert.deepStrictEqual({ whileDisabled, afterEnabling, closedAfterDisabling, afterReenabling: handles.length }, {
			whileDisabled: 0,
			afterEnabling: 1,
			closedAfterDisabling: true,
			afterReenabling: 2,
		});
	});

	test('closes the open warning when AI is disabled during policy resolution', async () => {
		const { gateService, handles, setAIDisabled } = createRestrictedNotificationFixture();
		gateService.setGateInfo({ state: AccountPolicyGateState.Restricted, reason: AccountPolicyGateUnsatisfiedReason.NoAccount });
		gateService.setGateInfo({ state: AccountPolicyGateState.Restricted, reason: AccountPolicyGateUnsatisfiedReason.PolicyNotResolved });
		await setAIDisabled(true);
		await setAIDisabled(false);

		assert.deepStrictEqual(handles.map(handle => handle.closed), [true]);
	});

	test('keeps a dismissal only until the restriction changes while AI features are disabled', async () => {
		const { gateService, handles, setAIDisabled } = createRestrictedNotificationFixture();
		const signedOut: IAccountPolicyGateInfo = { state: AccountPolicyGateState.Restricted, reason: AccountPolicyGateUnsatisfiedReason.NoAccount };
		gateService.setGateInfo(signedOut);
		handles[0].dismiss();
		await setAIDisabled(true);
		await setAIDisabled(false);
		const unchanged = handles.length;

		await setAIDisabled(true);
		gateService.setGateInfo({ state: AccountPolicyGateState.Restricted, reason: AccountPolicyGateUnsatisfiedReason.OrgNotApproved });
		gateService.setGateInfo(signedOut);
		const whileDisabled = handles.length;
		await setAIDisabled(false);

		assert.deepStrictEqual({ unchanged, whileDisabled, afterReenabling: handles.length }, {
			unchanged: 1,
			whileDisabled: 1,
			afterReenabling: 2,
		});
	});

	test('leaves update-required explanations to persistent surfaces without a duplicate dialog', async () => {
		const gateService = disposables.add(new TestAccountPolicyGateService());
		const defaultAccountService = disposables.add(new TestDefaultAccountService());
		const dialogService = new TestDialogService();
		const promptStub = sinon.stub(dialogService, 'prompt').resolves({});

		disposables.add(new AccountPolicyGateContribution(
			gateService,
			new MockContextKeyService(),
			new TestChatEntitlementService(),
			defaultAccountService,
			new NullLogService(),
			new TestNotificationService(),
			dialogService,
			new class extends mock<ICommandService>() { }(),
			new class extends mock<IOpenerService>() { }(),
			new class extends mock<IProductService>() { override readonly nameShort = 'Code'; }(),
			disposables.add(new InMemoryStorageService()),
			NullTelemetryService,
			new NullManagedSettingsService(),
			new TestConfigurationService(),
		));

		const updateRequiredInfo: IAccountPolicyGateInfo = {
			state: AccountPolicyGateState.Restricted,
			reason: AccountPolicyGateUnsatisfiedReason.ManagedSettingsRefresh,
			managedSettingsFreshness: {
				state: ManagedSettingsFreshnessState.Blocked,
				source: 'server',
				failure: ManagedSettingsFreshnessFailure.UpdateRequired,
			},
		};
		gateService.setGateInfo(updateRequiredInfo);
		gateService.setGateInfo(updateRequiredInfo);
		assert.strictEqual(promptStub.callCount, 0);

		defaultAccountService.setManagedSettingsCompatibilityError({
			errorCode: 'client_update_required',
			minimumClientVersion: '1.135.0',
		});
		defaultAccountService.setManagedSettingsCompatibilityError({
			errorCode: 'client_update_required',
			minimumClientVersion: '1.135.0',
		});
		await Promise.resolve();
		await Promise.resolve();

		assert.strictEqual(promptStub.callCount, 0);
	});
});

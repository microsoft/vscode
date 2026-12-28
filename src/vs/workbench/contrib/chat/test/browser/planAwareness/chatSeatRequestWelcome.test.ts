/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { stub } from 'sinon';
import { $ } from '../../../../../../base/browser/dom.js';
import { IAction } from '../../../../../../base/common/actions.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { IDefaultAccount } from '../../../../../../base/common/defaultAccount.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mockObject, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IGitHubAccountClient } from '../../../../../../platform/github/common/account/account.js';
import { CopilotSeatOrganization, IOrganizationsClient } from '../../../../../../platform/github/common/core/organizations.js';
import { RequestError } from '../../../../../../platform/github/common/types.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { IWorkbenchAssignmentService } from '../../../../../services/assignment/common/assignmentService.js';
import { AuthenticationSession, IAuthenticationService } from '../../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, IChatEntitlementService, SimulatedChatEntitlement, simulateEntitlementsData } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchGitHubService } from '../../../../../services/github/common/githubService.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { TestChatEntitlementService } from '../../../../../test/common/workbenchTestServices.js';
import { IChatWidget } from '../../../browser/chat.js';
import { IChatPlanAwarenessService, PlanNudgeAction } from '../../../browser/planAwareness/chatPlanAwarenessService.js';
import { ChatPlanWelcome } from '../../../browser/planAwareness/chatPlanWelcome.js';
import { chatWelcomeContentRegistry } from '../../../browser/viewsWelcome/chatWelcomeContent.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { ChatMode } from '../../../common/chatModes.js';
import { IChatRequestAcceptedEvent, IChatService } from '../../../common/chatService/chatService.js';
import { ChatAgentLocation } from '../../../common/constants.js';
import { ILanguageModelChatMetadata } from '../../../common/languageModels.js';
import { LEVEL_UP_ENABLED_SETTING_ID, OPEN_LEVEL_UP_COMMAND_ID } from '../../../common/levelUp/levelUpEntryPoints.js';
import { IPlanSummary, PlanNudgeId } from '../../../common/planAwareness/chatPlanAwareness.js';

suite('ChatSeatRequestWelcome', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const minute = 60_000;
	const org: CopilotSeatOrganization = { id: 1, login: 'octo-org', name: 'Octo Org', copilot_seat_status: 'requestable', requested_at: null };
	const other = { ...org, id: 2, login: 'other', name: 'Other' };
	const pending: CopilotSeatOrganization = { ...org, copilot_seat_status: 'requested', requested_at: '2026-01-10T12:00:00Z' };
	const assigned: CopilotSeatOrganization = { ...org, copilot_seat_status: 'has_seat' };
	const paidPlan: IPlanSummary = {
		paidByOrganization: true, planName: 'Copilot Business', organization: org.login, credits: undefined,
		models: ['Claude Opus 5.5', 'GPT'], modelIds: ['claude-opus-5.5', 'gpt'], modelFamilies: ['Claude', 'GPT'], hasMoreModels: true, harnesses: [],
	};

	function setupWelcome(organizations = [org], storage = store.add(new InMemoryStorageService()), accountId = '1') {
		const entitlement = new class extends TestChatEntitlementService {
			readonly simulatedEntitlementObs = observableValue<SimulatedChatEntitlement | undefined>(this, undefined);
		}();
		const configuration = new TestConfigurationService();
		const context = store.add(new ContextKeyService(configuration));
		const accepted = store.add(new Emitter<IChatRequestAcceptedEvent>());
		const plan = observableValue<IPlanSummary | undefined>({}, undefined);
		const instantiation = store.add(new TestInstantiationService());
		const opener = mockObject<IOpenerService>()({ _serviceBrand: undefined });
		const log = mockObject<ILogService>()({ _serviceBrand: undefined });
		instantiation.stub(IOpenerService, opener);
		instantiation.stub(IHoverService, upcastPartial<IHoverService>({}));
		ChatContextKeys.enabled.bindTo(context).set(true);
		const changed = store.add(new Emitter<void>());
		const focus = store.add(new Emitter<boolean>());
		let focused = true;
		const setFocus = (value: boolean) => {
			focused = value;
			focus.fire(value);
		};
		instantiation.stub(IHostService, { get hasFocus() { return focused; }, onDidChangeFocus: focus.event });
		const refetched = store.add(new Emitter<void>());
		const assignments = mockObject<IWorkbenchAssignmentService>()({ _serviceBrand: undefined, onDidRefetchAssignments: refetched.event });
		const telemetry = new TestExperimentTriggerTelemetryService();
		const menu: IAction[] = [];
		const api = mockObject<IOrganizationsClient>()();
		api.listCopilotSeatRequests.resolves({ total_count: organizations.length, organizations });
		api.requestCopilotSeat.resolves('created');
		const invalidated = store.add(new Emitter<void>());
		const disposeClient = stub();
		const client = upcastPartial<IGitHubAccountClient>({ organizations: api, onDidInvalidate: invalidated.event, dispose: disposeClient });
		const github = mockObject<IWorkbenchGitHubService>()({ _serviceBrand: undefined, onDidChangeDefaultClient: changed.event });
		github.acquireAccountApiClient.resolves(client);
		const selected = { id: 'session', account: { id: accountId, label: 'octocat' }, scopes: ['repo'], accessToken: 'test-token' };
		const account: IDefaultAccount = { authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, enterprise: false, accountId, accountName: 'octocat', sessionId: selected.id, entitlementsData: simulateEntitlementsData(ChatEntitlement.Free, undefined) };
		const auth = mockObject<IAuthenticationService>()({ _serviceBrand: undefined });
		auth.getSessions.resolves([selected]);
		const accountChanged = store.add(new Emitter<IDefaultAccount | null>());
		const accounts: Pick<IDefaultAccountService, 'getDefaultAccount' | 'onDidChangeDefaultAccount' | 'resolveGitHubUrl'> & { currentDefaultAccount: IDefaultAccount | null } = {
			currentDefaultAccount: account,
			getDefaultAccount: async (): Promise<IDefaultAccount | null> => accounts.currentDefaultAccount,
			onDidChangeDefaultAccount: accountChanged.event,
			resolveGitHubUrl: (path: string) => `https://github.com/${path}`,
		};
		const setPlan = (value: SimulatedChatEntitlement) => {
			accounts.currentDefaultAccount = { ...account, entitlementsData: simulateEntitlementsData(value, undefined) };
			entitlement.entitlementObs.set(value, undefined);
		};
		entitlement.update = async () => setPlan(ChatEntitlement.Business);
		const actions: PlanNudgeAction[] = [];
		instantiation.stub(IChatEntitlementService, entitlement);
		instantiation.stub(IContextKeyService, context);
		instantiation.stub(IDefaultAccountService, accounts);
		instantiation.stub(IAuthenticationService, { getSessions: auth.getSessions });
		instantiation.stub(IWorkbenchGitHubService, github);
		instantiation.stub(IWorkbenchAssignmentService, assignments);
		instantiation.stub(ITelemetryService, telemetry);
		instantiation.stub(IContextMenuService, { showContextMenu: delegate => menu.push(...delegate.getActions?.() ?? []) });
		instantiation.stub(IStorageService, storage);
		instantiation.stub(ILogService, log);
		instantiation.stub(IChatService, { onDidAcceptRequest: accepted.event });
		instantiation.stub(IChatPlanAwarenessService, {
			plan, openedFromSuggestion: constObservable(true), developerMode: constObservable(new Set<PlanNudgeId>()),
			recordAction: (_id, _surface, action) => actions.push(action),
		});
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(ICommandService, {});
		const previous = new Set(chatWelcomeContentRegistry.get());
		const welcome = store.add(instantiation.createInstance(ChatPlanWelcome));
		const container = $('div');
		const planContainer = $('div');
		const visible = observableValue({}, false);
		const picker: string[] = [];
		const models = [
			{ identifier: 'copilot/opus', metadata: upcastPartial<ILanguageModelChatMetadata>({ id: 'claude-opus-5.5', name: 'Claude Opus 5.5', vendor: 'copilot', isUserSelectable: true }) },
			{ identifier: 'copilot/gpt', metadata: upcastPartial<ILanguageModelChatMetadata>({ id: 'gpt', name: 'GPT', vendor: 'copilot', isUserSelectable: true }) },
			{ identifier: 'copilot/mini', metadata: upcastPartial<ILanguageModelChatMetadata>({ id: 'mini', name: 'Mini', vendor: 'copilot', isUserSelectable: true }) },
		];
		const input = upcastPartial<IChatWidget['input']>({
			availableLanguageModels: models, currentModeObs: constObservable(ChatMode.Agent),
			getModelPickerControl: () => ({
				element: container,
				select: id => { picker.push(`select ${id}`); return true; },
				open: options => picker.push(`open ${options.initialFocusItemId}`),
			}),
		});
		const widget = upcastPartial<IChatWidget>({ location: ChatAgentLocation.Chat, input, onDidChangeViewModel: Event.None });
		for (const contribution of chatWelcomeContentRegistry.get()) {
			if (!previous.has(contribution)) {
				store.add(contribution.render(contribution === welcome ? planContainer : container, { visible, widget }));
			}
		}
		const show = async (value: SimulatedChatEntitlement = ChatEntitlement.Free) => {
			setPlan(value);
			visible.set(true, undefined);
			await timeout(0);
		};
		const button = () => container.querySelector<HTMLElement>('.monaco-text-button');
		const send = () => accepted.fire({ chatSessionResource: URI.parse('local:/session'), isNewSession: false });
		return { entitlement, visible, changed, assignments, refetched, telemetry, auth, selected, api, menu, storage, container, button, show, send, plan, picker, configuration, opener, log, accounts, accountChanged, setPlan, setFocus, invalidated, disposeClient, github, client, planContainer, actions, models };
	}

	test('waits for the initial account even when the cached entitlement stays Free', async () => {
		const { accounts, entitlement, visible, api, button } = setupWelcome();
		const initial = accounts.currentDefaultAccount;
		const ready = new DeferredPromise<IDefaultAccount | null>();
		accounts.currentDefaultAccount = null;
		accounts.getDefaultAccount = () => ready.p;
		entitlement.entitlementObs.set(ChatEntitlement.Free, undefined);
		visible.set(true, undefined);
		await timeout(0);
		const before = api.listCopilotSeatRequests.callCount;
		accounts.currentDefaultAccount = initial;
		await ready.complete(initial);
		await timeout(0);
		assert.deepStrictEqual([before, api.listCopilotSeatRequests.callCount, button()?.textContent], [0, 1, 'Request']);
	});

	test('does not offer or submit real requests for a simulated or mismatched plan', async () => {
		const { accounts, accountChanged, entitlement, visible, api, container, menu, button, setPlan } = setupWelcome([org, other]);
		setPlan(ChatEntitlement.Pro);
		entitlement.entitlementObs.set(ChatEntitlement.Free, undefined);
		visible.set(true, undefined);
		await timeout(0);
		const stale = api.listCopilotSeatRequests.callCount;
		entitlement.simulatedEntitlementObs.set(ChatEntitlement.Free, undefined);
		setPlan(ChatEntitlement.Free);
		accountChanged.fire(accounts.currentDefaultAccount);
		await timeout(0);
		const simulated = api.listCopilotSeatRequests.callCount;
		entitlement.simulatedEntitlementObs.set(undefined, undefined);
		await timeout(0);
		container.querySelector<HTMLElement>('.monaco-dropdown-button')!.click();
		entitlement.simulatedEntitlementObs.set(ChatEntitlement.Free, undefined);
		await menu[0].run();
		assert.deepStrictEqual([stale, simulated, button(), api.requestCopilotSeat.callCount], [0, 0, null, 0]);
	});

	test('session failures share one delayed retry across reopenings, windows and client changes', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const first = setupWelcome();
		const second = setupWelcome([], first.storage);
		first.auth.getSessions.rejects(new Error('offline'));
		second.auth.getSessions.rejects(new Error('offline'));
		await Promise.all([first.show(), second.show()]);
		first.visible.set(false, undefined);
		await first.show();
		first.changed.fire();
		await timeout(5 * minute - 1);
		const calls = () => first.auth.getSessions.callCount + second.auth.getSessions.callCount;
		const beforeRetry = calls();
		await timeout(2);
		second.changed.fire();
		const restored = setupWelcome([], first.storage);
		await restored.show();
		await timeout(23 * 60 * minute);
		assert.deepStrictEqual([beforeRetry, calls(), restored.auth.getSessions.callCount, first.api.listCopilotSeatRequests.callCount, second.api.listCopilotSeatRequests.callCount], [1, 2, 0, 0, 0]);
	}));

	test('a session timeout and a failed status check exhaust the same retry', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const view = setupWelcome();
		const sessions = new DeferredPromise<readonly AuthenticationSession[]>();
		view.auth.getSessions.onFirstCall().returns(sessions.p);
		view.api.listCopilotSeatRequests.rejects(new Error('offline'));
		await view.show();
		await timeout(5_001);
		await sessions.complete([view.selected]);
		await timeout(5 * minute - 2);
		const beforeRetry = view.api.listCopilotSeatRequests.callCount;
		await timeout(6 * minute);
		view.visible.set(false, undefined);
		await view.show();
		assert.deepStrictEqual([beforeRetry, view.auth.getSessions.callCount, view.api.listCopilotSeatRequests.callCount], [0, 2, 1]);
	}));

	test('a mismatched session waits for a client change instead of retrying or checking another account', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const view = setupWelcome();
		view.auth.getSessions.onFirstCall().resolves([{ ...view.selected, account: { id: '2', label: 'other' } }]);
		await view.show();
		view.changed.fire();
		await timeout(6 * minute);
		const before = [view.auth.getSessions.callCount, view.api.listCopilotSeatRequests.callCount];
		view.changed.fire();
		await timeout(0);
		assert.deepStrictEqual([before, view.api.listCopilotSeatRequests.callCount, view.button()?.textContent], [[1, 0], 1, 'Request']);
	}));

	test('missing permissions allow only one delayed retry across client changes and windows', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const first = setupWelcome();
		const second = setupWelcome([], first.storage);
		first.auth.getSessions.resolves([]);
		second.auth.getSessions.resolves([]);
		await first.show();
		await second.show();
		await timeout(5 * minute - 1);
		const calls = () => first.auth.getSessions.callCount + second.auth.getSessions.callCount;
		const before = calls();
		await timeout(2);
		second.changed.fire();
		await timeout(0);
		const after = calls();
		await timeout(6 * minute);
		first.changed.fire();
		second.changed.fire();
		await timeout(0);
		const restored = setupWelcome([], first.storage);
		await restored.show();
		assert.deepStrictEqual([before, after, calls(), restored.auth.getSessions.callCount, first.api.listCopilotSeatRequests.callCount, second.api.listCopilotSeatRequests.callCount], [1, 2, 2, 0, 0, 0]);
	}));

	test('delays acquisition retries across reopenings and drops an invalidated client without replaying a write', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { api, button, show, visible, github, invalidated, disposeClient } = setupWelcome();
		github.acquireAccountApiClient.onFirstCall().rejects(new Error('offline'));
		await show();
		const failed = [button(), github.acquireAccountApiClient.callCount];
		visible.set(false, undefined);
		await show();
		await timeout(5 * minute - 1);
		const beforeRetry = github.acquireAccountApiClient.callCount;
		await timeout(2);
		const sent = new DeferredPromise<'created'>();
		api.requestCopilotSeat.returns(sent.p);
		button()!.click();
		await timeout(0);
		invalidated.fire();
		await sent.complete('created');
		await timeout(0);
		assert.deepStrictEqual([failed, beforeRetry, disposeClient.callCount, api.listCopilotSeatRequests.callCount, api.requestCopilotSeat.callCount, button()?.textContent],
			[[null, 1], 1, 2, 1, 1, 'Request']);
	}));

	test('a hung acquisition shares the retry budget and disposes the late client', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const first = setupWelcome();
		const acquired = new DeferredPromise<IGitHubAccountClient>();
		first.github.acquireAccountApiClient.returns(acquired.p);
		await first.show();
		await timeout(5_001);
		first.visible.set(false, undefined);
		const second = setupWelcome([], first.storage);
		second.github.acquireAccountApiClient.rejects(new Error('unavailable'));
		await second.show();
		await acquired.complete(first.client);
		await timeout(6 * minute);
		second.visible.set(false, undefined);
		await second.show();
		await timeout(23 * 60 * minute);
		assert.deepStrictEqual([first.disposeClient.callCount, first.api.listCopilotSeatRequests.callCount, second.github.acquireAccountApiClient.callCount], [1, 0, 1]);
	}));

	test('only looks up seats in visible empty Chat for a signed-in unpaid account with AI enabled', async () => {
		const { visible, entitlement, api, container } = setupWelcome();
		entitlement.entitlementObs.set(ChatEntitlement.Free, undefined);
		entitlement.entitlementObs.set(ChatEntitlement.Unknown, undefined);
		visible.set(true, undefined);
		for (const value of [ChatEntitlement.Unresolved, ChatEntitlement.Pro, ChatEntitlement.Business, ChatEntitlement.Enterprise]) {
			entitlement.entitlementObs.set(value, undefined);
		}
		entitlement.sentimentObs.set({ hidden: true }, undefined);
		entitlement.entitlementObs.set(ChatEntitlement.Free, undefined);
		await timeout(0);
		assert.strictEqual(api.listCopilotSeatRequests.callCount, 0);
		entitlement.sentimentObs.set({}, undefined);
		await timeout(0);
		visible.set(false, undefined);
		visible.set(true, undefined);
		assert.deepStrictEqual([api.listCopilotSeatRequests.callCount, container.querySelector('.chat-plan-welcome-title')?.textContent],
			[1, 'Octo Org offers Copilot']);
		entitlement.entitlementObs.set(ChatEntitlement.Pro, undefined);
		assert.strictEqual(container.childElementCount, 0);
	});

	test('ignores an old account response and never offers an unavailable seat', async () => {
		const { api, show, changed, container, telemetry } = setupWelcome([{ ...org, copilot_seat_status: 'cannot_request' }, { ...other, copilot_seat_status: 'no_copilot' }]);
		const stale = new DeferredPromise<{ organizations: CopilotSeatOrganization[]; total_count: number }>();
		api.listCopilotSeatRequests.onFirstCall().returns(stale.p);
		await show();
		changed.fire();
		await stale.complete({ total_count: 1, organizations: [org] });
		await timeout(0);
		assert.deepStrictEqual([api.listCopilotSeatRequests.callCount, container.childElementCount, telemetry.triggers], [1, 0, []]);
	});

	for (const override of [false, true]) {
		test(`triggers copy treatments on display and updates in place (override: ${override})`, async () => {
			const { assignments, refetched, telemetry, container, button, show } = setupWelcome();
			if (override) {
				assignments.getTreatment.withArgs('chatSeatRequestTitle').resolves('Get Copilot through {org}');
				assignments.getTreatment.withArgs('chatSeatRequestMessage').resolves('Ask {org} for access.');
				assignments.getTreatment.withArgs('chatSeatRequestAction').resolves('Request from {org}');
			}
			await show();
			const title = container.querySelector('.chat-plan-welcome-title');
			const message = container.querySelector('.chat-seat-request-message');
			const defaultMessage = 'Octo Org provides Copilot subscriptions to team members on request.';
			assert.deepStrictEqual([title?.textContent, message?.textContent, button()?.textContent, telemetry.triggers], [
				override ? 'Get Copilot through Octo Org' : 'Octo Org offers Copilot',
				override ? 'Ask Octo Org for access.' : defaultMessage,
				override ? 'Request from Octo Org' : 'Request',
				['chatSeatRequestTitle', 'chatSeatRequestMessage', 'chatSeatRequestAction'],
			]);
			assignments.getTreatment.withArgs('chatSeatRequestTitle').resolves('Copilot at {organization}');
			assignments.getTreatment.withArgs('chatSeatRequestMessage').resolves('Unknown {placeholder}');
			assignments.getTreatment.withArgs('chatSeatRequestAction').resolves('Ask Admin');
			refetched.fire();
			await timeout(0);
			assert.deepStrictEqual([title?.textContent, message?.textContent, button()?.textContent], ['Copilot at Octo Org', defaultMessage, 'Ask Admin']);
		});
	}

	test('submits once on click and restores the pending organization and date only for the same account', async () => {
		const { api, show, storage, button, container } = setupWelcome();
		const sent = new DeferredPromise<'created'>();
		api.requestCopilotSeat.returns(sent.p);
		await show();
		button()!.click();
		button()!.click();
		await timeout(0);
		assert.deepStrictEqual([api.requestCopilotSeat.args.map(args => args[0]), button()?.getAttribute('aria-disabled')], [['octo-org'], 'true']);
		await sent.complete('created');
		await timeout(0);
		const restored = setupWelcome([org], storage);
		restored.api.listCopilotSeatRequests.rejects(new Error('offline'));
		const different = setupWelcome([], storage, '2');
		await Promise.all([restored.show(), different.show()]);
		assert.match(container.querySelector('time')!.textContent, /^Requested .+/);
		assert.deepStrictEqual([button(), container.querySelector('.chat-seat-request-message')?.textContent, restored.container.textContent, different.container.textContent],
			[null, `Octo Org${container.querySelector('time')!.textContent}Pending`, container.textContent, '']);
	});

	test('pairs each organization with its own status badge and only shows known submission dates', async () => {
		const requestedAt = '2026-01-10T12:00:00Z';
		const { show, container } = setupWelcome([
			{ ...org, copilot_seat_status: 'denied', requested_at: requestedAt },
			{ ...other, copilot_seat_status: 'requested' },
		]);
		await show();
		assert.deepStrictEqual(Array.from(container.querySelectorAll('li'), row => ({
			name: row.querySelector('strong')?.textContent,
			requested: row.querySelector('time')?.dateTime,
			status: row.querySelector('.chat-seat-request-status')?.textContent,
			decorativeIcon: row.querySelector('.codicon')?.getAttribute('aria-hidden'),
		})), [
			{ name: 'Octo Org', requested: requestedAt, status: 'Declined', decorativeIcon: 'true' },
			{ name: 'Other', requested: undefined, status: 'Pending', decorativeIcon: 'true' },
		]);
	});

	test('the split button offers only other eligible organizations and keeps the primary available while pending', async () => {
		const { api, menu, show, container, button, assignments } = setupWelcome([org, { ...org, id: 3, name: 'Unavailable', copilot_seat_status: 'cannot_request' }, other]);
		assignments.getTreatment.withArgs('chatSeatRequestAction').resolves('Get Copilot from {org}');
		await show();
		container.querySelector<HTMLElement>('.monaco-dropdown-button')!.click();
		assert.deepStrictEqual([button()?.textContent, menu.map(action => action.label), api.requestCopilotSeat.callCount], ['Get Copilot from Octo Org', ['Get Copilot from Other'], 0]);
		await menu[0].run();
		await menu[0].run();
		assert.deepStrictEqual([button()?.textContent, container.querySelector('.monaco-dropdown-button'), api.requestCopilotSeat.args.map(args => args[0])], ['Get Copilot from Octo Org', null, ['other']]);
		button()!.click();
		await timeout(0);
		assert.deepStrictEqual([button(), api.requestCopilotSeat.args.map(args => args[0])], [null, ['other', 'octo-org']]);
	});

	test('distinguishes matching display names and ignores an action from a previous account', async () => {
		const { api, show, menu, button, changed, container, assignments } = setupWelcome([org, { ...other, name: org.name }]);
		assignments.getTreatment.withArgs('chatSeatRequestAction').resolves('Ask Admin');
		await show();
		container.querySelector<HTMLElement>('.monaco-dropdown-button')!.click();
		changed.fire();
		await timeout(0);
		await menu[0].run();
		assert.deepStrictEqual([button()?.textContent, menu[0].label, api.requestCopilotSeat.callCount], ['Request from octo-org', 'Request from other', 0]);
	});

	test('shares eligibility across windows and reloads for 24 hours, without polling', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const first = setupWelcome();
		const second = setupWelcome([org], first.storage);
		await Promise.all([first.show(), second.show()]);
		const counts = [first.api.listCopilotSeatRequests.callCount + second.api.listCopilotSeatRequests.callCount];
		await timeout(24 * 60 * minute - 1);
		const restored = setupWelcome([org], first.storage);
		await restored.show();
		counts.push(restored.api.listCopilotSeatRequests.callCount);
		await timeout(minute);
		counts.push(restored.api.listCopilotSeatRequests.callCount);
		restored.visible.set(false, undefined);
		await restored.show();
		assert.deepStrictEqual([counts, restored.api.listCopilotSeatRequests.callCount, first.button()?.textContent, second.button()?.textContent],
			[[1, 0, 0], 1, 'Request', 'Request']);
	}));

	test('two failed eligibility checks stop timers and suppress new checks for 24 hours', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const first = setupWelcome();
		first.api.listCopilotSeatRequests.rejects(new Error('offline'));
		await first.show();
		await timeout(5 * minute - 1);
		const before = first.api.listCopilotSeatRequests.callCount;
		await timeout(2);
		const second = setupWelcome([], first.storage);
		await second.show();
		await timeout(24 * 60 * minute - 2);
		second.setFocus(false);
		second.setFocus(true);
		await timeout(minute);
		const after = second.api.listCopilotSeatRequests.callCount;
		second.visible.set(false, undefined);
		await second.show();
		assert.deepStrictEqual([before, first.api.listCopilotSeatRequests.callCount, after, second.api.listCopilotSeatRequests.callCount], [1, 2, 0, 1]);
	}));

	test('concurrent submissions merge and the newly focused window checks both requests', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const first = setupWelcome([org, other]);
		const second = setupWelcome([org, other], first.storage);
		await Promise.all([first.show(), second.show()]);
		second.container.querySelector<HTMLElement>('.monaco-dropdown-button')!.click();
		first.button()!.click();
		await second.menu[0].run();
		await timeout(0);
		first.setFocus(false);
		second.setFocus(false);
		const third = setupWelcome([], first.storage);
		await third.show();
		const rows = () => Array.from(third.container.querySelectorAll('li strong'), el => el.textContent);
		const restored = rows();
		third.setFocus(false);
		second.setFocus(true);
		second.api.listCopilotSeatRequests.resolves({ total_count: 2, organizations: [pending, { ...other, copilot_seat_status: 'denied' }] });
		await timeout(30 * minute + 1);
		assert.deepStrictEqual([restored, first.api.listCopilotSeatRequests.callCount + second.api.listCopilotSeatRequests.callCount,
			...[first, second, third].map(view => Array.from(view.container.querySelectorAll('.chat-seat-request-status'), el => el.textContent))],
			[['Octo Org', 'Other'], 2, ['Pending', 'Declined'], ['Pending', 'Declined'], ['Pending', 'Declined']]);
	}));

	test('a passive window takes over the pending timer after submission elsewhere', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const first = setupWelcome();
		const second = setupWelcome([pending], first.storage);
		await first.show();
		await second.show();
		second.setFocus(false);
		first.button()!.click();
		await timeout(0);
		first.setFocus(false);
		second.setFocus(true);
		await timeout(30 * minute + 1);
		assert.deepStrictEqual([second.api.listCopilotSeatRequests.callCount, second.container.querySelector('.chat-seat-request-status')?.textContent], [1, 'Pending']);
	}));

	test('a successful submission and paid transition do not restart failed status checks', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const view = setupWelcome([pending, other]);
		await view.show();
		view.api.listCopilotSeatRequests.rejects(new Error('offline'));
		await timeout(35 * minute + 1);
		view.button()!.click();
		await timeout(0);
		const pendingCount = view.container.querySelectorAll('.chat-seat-request-status').length;
		await view.show(ChatEntitlement.Business);
		await timeout(31 * minute);
		assert.deepStrictEqual([pendingCount, view.api.requestCopilotSeat.callCount, view.api.listCopilotSeatRequests.callCount], [2, 1, 3]);
	}));

	test('a failed POST resumes a pending check that came due during submission', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { api, show, button, container } = setupWelcome([pending, other]);
		await show();
		await timeout(30 * minute - 500);
		const sent = new DeferredPromise<'created'>();
		api.requestCopilotSeat.returns(sent.p);
		button()!.click();
		await timeout(1_000);
		const during = api.listCopilotSeatRequests.callCount;
		api.listCopilotSeatRequests.resolves({ total_count: 2, organizations: [{ ...pending, copilot_seat_status: 'denied' }, other] });
		await sent.error(new Error('failed'));
		await timeout(0);
		assert.deepStrictEqual([during, api.listCopilotSeatRequests.callCount, container.querySelector('.chat-seat-request-status')?.textContent], [1, 2, 'Declined']);
	}));

	test('polls pending requests only in focused visible empty Chat and stops on denial', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { api, show, container, visible, button, setFocus } = setupWelcome([org, other]);
		await show();
		button()!.click();
		await timeout(0);
		const badge = () => container.querySelector('.chat-seat-request-status')?.textContent;
		assert.deepStrictEqual([badge(), button()?.textContent], ['Pending', 'Request from Other']);
		api.listCopilotSeatRequests.resolves({ total_count: 2, organizations: [pending, other] });
		await timeout(30 * minute - 1);
		const counts = [api.listCopilotSeatRequests.callCount];
		await timeout(2);
		counts.push(api.listCopilotSeatRequests.callCount);
		setFocus(false);
		await timeout(31 * minute);
		visible.set(false, undefined);
		setFocus(true);
		await timeout(31 * minute);
		counts.push(api.listCopilotSeatRequests.callCount);
		api.listCopilotSeatRequests.resolves({ total_count: 2, organizations: [{ ...pending, copilot_seat_status: 'denied' }, other] });
		await show();
		await timeout(61 * minute);
		assert.deepStrictEqual([counts, api.listCopilotSeatRequests.callCount, badge(), button()?.textContent],
			[[1, 2, 2], 3, 'Declined', 'Request from Other']);
	}));

	for (const failure of ['offline', 'timeout']) {
		test(`retries a failed pending check only once across windows (${failure})`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const first = setupWelcome([pending]);
			await first.show();
			first.api.listCopilotSeatRequests.callsFake(async () => {
				if (failure === 'timeout') {
					await timeout(minute);
				}
				throw new Error(failure);
			});
			await timeout(30 * minute + 6_000);
			const second = setupWelcome([], first.storage);
			second.api.listCopilotSeatRequests.rejects(new Error('offline'));
			await second.show();
			const calls = () => first.api.listCopilotSeatRequests.callCount + second.api.listCopilotSeatRequests.callCount;
			await timeout(4 * minute);
			const before = calls();
			await timeout(2 * minute);
			const after = calls();
			await timeout(6 * 60 * minute);
			second.changed.fire();
			await timeout(0);
			assert.deepStrictEqual([before, after, calls(), second.container.querySelector('.chat-seat-request-status')?.textContent],
				[2, 3, 3, 'Pending']);
		}));
	}

	test('only an assignment matching a pending organization on this account counts as approval', async () => {
		const first = setupWelcome([pending]);
		await first.show();
		first.send();
		const differentAccount = setupWelcome([assigned], first.storage, '2');
		const differentOrganization = setupWelcome([pending, { ...other, copilot_seat_status: 'has_seat' }], first.storage);
		await Promise.all([differentAccount.show(), differentOrganization.show(ChatEntitlement.Business)]);
		assert.deepStrictEqual([first.container.querySelector('.chat-seat-request-status')?.textContent, differentAccount.container.textContent,
		differentOrganization.api.listCopilotSeatRequests.callCount, differentOrganization.container.textContent], ['Pending', '', 1, '']);
	});

	test('an already paid window reconciles a newly shared request without checking before it exists', async () => {
		const paid = setupWelcome([assigned]);
		await paid.show(ChatEntitlement.Business);
		const first = setupWelcome([org], paid.storage);
		await first.show();
		const before = paid.auth.getSessions.callCount;
		first.button()!.click();
		await timeout(0);
		assert.deepStrictEqual([before, paid.api.listCopilotSeatRequests.callCount, paid.container.querySelector('.chat-seat-request-status')?.textContent], [0, 1, 'Seat approved']);
	});

	test('a hidden paid transition supersedes an in-flight unpaid check without spending the retry', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const view = setupWelcome([pending]);
		await view.show();
		const stale = new DeferredPromise<{ total_count: number; organizations: CopilotSeatOrganization[] }>();
		view.api.listCopilotSeatRequests.onSecondCall().returns(stale.p);
		await timeout(30 * minute + 1);
		view.visible.set(false, undefined);
		view.api.listCopilotSeatRequests.onThirdCall().rejects(new Error('offline'));
		view.setPlan(ChatEntitlement.Business);
		await timeout(0);
		const onTransition = view.api.listCopilotSeatRequests.callCount;
		await stale.complete({ total_count: 1, organizations: [pending] });
		view.api.listCopilotSeatRequests.resolves({ total_count: 1, organizations: [assigned] });
		await view.show(ChatEntitlement.Business);
		await timeout(5 * minute + 1);
		assert.deepStrictEqual([onTransition, view.api.listCopilotSeatRequests.callCount, view.container.querySelector('.chat-seat-request-status')?.textContent], [3, 4, 'Seat approved']);
	}));

	test('a stale offer during paid reconciliation keeps polling the recent request', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const view = setupWelcome();
		await view.show();
		view.button()!.click();
		await timeout(0);
		await view.show(ChatEntitlement.Business);
		view.api.listCopilotSeatRequests.resolves({ total_count: 1, organizations: [assigned] });
		await timeout(30 * minute + 1);
		assert.deepStrictEqual([view.api.listCopilotSeatRequests.callCount, view.container.querySelector('.chat-seat-request-status')?.textContent], [3, 'Seat approved']);
	}));

	test('an unrelated seat hides offers without losing pending or declined requests', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const first = setupWelcome([pending]);
		await first.show();
		first.visible.set(false, undefined);
		await timeout(30 * minute);
		const existingSeat: CopilotSeatOrganization = { ...other, copilot_seat_status: 'has_seat' };
		const mixed = setupWelcome([existingSeat, pending, { ...org, id: 3, login: 'third', name: 'Third', copilot_seat_status: 'denied' }, { ...org, id: 4 }], first.storage);
		await mixed.show();
		assert.deepStrictEqual([mixed.button(), ...Array.from(mixed.container.querySelectorAll('.chat-seat-request-status'), badge => badge.textContent)],
			[null, 'Pending', 'Declined']);

		const paid = setupWelcome([existingSeat, assigned], mixed.storage);
		await paid.show(ChatEntitlement.Business);
		assert.deepStrictEqual([paid.container.querySelector('.chat-seat-request-status')?.textContent, paid.container.querySelector('.chat-plan-welcome-facts')?.textContent],
			['Seat approved', 'You now have access to Copilot through Octo Org.']);
		mixed.visible.set(false, undefined);
	}));

	test('using an approved seat keeps a pending request at another organization', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const otherRequest: CopilotSeatOrganization = { ...other, copilot_seat_status: 'requested', requested_at: pending.requested_at };
		const first = setupWelcome([pending, otherRequest]);
		await first.show();
		const paid = setupWelcome([assigned, otherRequest], first.storage);
		await paid.show(ChatEntitlement.Business);
		paid.send();
		await timeout(0);
		first.visible.set(false, undefined);
		paid.visible.set(false, undefined);
		await timeout(30 * minute);
		const restored = setupWelcome([assigned, { ...other, copilot_seat_status: 'has_seat' }], first.storage);
		await restored.show(ChatEntitlement.Business);
		assert.deepStrictEqual([paid.container.textContent, restored.container.querySelector('.chat-plan-welcome-facts')?.textContent],
			['', 'You now have access to Copilot through Other.']);
	}));

	test('restores approval on the paid plan and clears it only after sending a new message', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const first = setupWelcome();
		await first.show();
		first.button()!.click();
		await timeout(0);
		first.api.listCopilotSeatRequests.resolves({ total_count: 1, organizations: [assigned] });
		await timeout(30 * minute + 1);
		assert.deepStrictEqual([first.entitlement.entitlementObs.get(), first.container.querySelector('.chat-seat-request-status')?.textContent,
		first.container.querySelector('.chat-plan-welcome-facts')?.textContent, first.button()],
			[ChatEntitlement.Business, 'Seat approved', 'You now have access to Copilot through Octo Org.', null]);

		const restored = setupWelcome([], first.storage);
		const account = new DeferredPromise<IDefaultAccount | null>();
		restored.accounts.getDefaultAccount = () => account.p;
		restored.plan.set(paidPlan, undefined);
		await restored.show(ChatEntitlement.Business);
		const before = restored.planContainer.textContent;
		await account.complete(restored.accounts.currentDefaultAccount);
		await timeout(0);
		assert.deepStrictEqual([before, restored.actions, restored.container.querySelector('.chat-seat-request-status')?.textContent, restored.api.listCopilotSeatRequests.callCount],
			['', [], 'Seat approved', 0]);
		restored.send();
		await timeout(0);
		const next = setupWelcome([assigned], first.storage);
		await next.show(ChatEntitlement.Business);
		assert.deepStrictEqual([restored.container.textContent, restored.actions, next.container.textContent, next.api.listCopilotSeatRequests.callCount], ['', [PlanNudgeAction.Shown], '', 0]);
	}));

	for (const visible of [false, true]) {
		test(`an early paid message consumes only the matching approval (check started: ${visible})`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const otherRequest = { ...pending, id: other.id, login: other.login, name: other.name };
			const first = setupWelcome([pending, otherRequest]);
			await first.show();
			const paid = setupWelcome([], first.storage);
			const response = new DeferredPromise<{ total_count: number; organizations: CopilotSeatOrganization[] }>();
			paid.api.listCopilotSeatRequests.returns(response.p);
			paid.setPlan(ChatEntitlement.Enterprise);
			paid.visible.set(visible, undefined);
			await timeout(0);
			paid.send();
			await timeout(0);
			await response.complete({ total_count: 2, organizations: [assigned, otherRequest] });
			await paid.show(ChatEntitlement.Enterprise);
			first.visible.set(false, undefined);
			paid.visible.set(false, undefined);
			await timeout(30 * minute);
			const restored = setupWelcome([assigned, { ...other, copilot_seat_status: 'has_seat' }], first.storage);
			await restored.show(ChatEntitlement.Enterprise);
			assert.deepStrictEqual([paid.api.listCopilotSeatRequests.callCount, paid.container.textContent, restored.container.querySelector('.chat-plan-welcome-facts')?.textContent],
				[1, '', 'You now have access to Copilot through Other.']);
		}));
	}

	test('using a restored approval also consumes a second assignment being checked', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const otherRequest = { ...pending, id: other.id, login: other.login, name: other.name };
		const bothAssigned = [assigned, { ...otherRequest, copilot_seat_status: assigned.copilot_seat_status }];
		const first = setupWelcome([pending, otherRequest]);
		await first.show();
		const firstApproval = setupWelcome([assigned, otherRequest], first.storage);
		await firstApproval.show(ChatEntitlement.Business);
		first.visible.set(false, undefined);
		firstApproval.visible.set(false, undefined);
		await timeout(30 * minute);
		const paid = setupWelcome([], first.storage);
		const response = new DeferredPromise<{ total_count: number; organizations: CopilotSeatOrganization[] }>();
		paid.api.listCopilotSeatRequests.returns(response.p);
		await paid.show(ChatEntitlement.Business);
		paid.send();
		await timeout(0);
		await response.complete({ total_count: 2, organizations: bothAssigned });
		await timeout(0);
		const restored = setupWelcome(bothAssigned, first.storage);
		await restored.show(ChatEntitlement.Business);
		assert.deepStrictEqual([paid.api.listCopilotSeatRequests.callCount, paid.container.textContent, restored.container.textContent], [1, '', '']);
	}));

	for (const outcome of ['assigned', 'pending', 'offline']) {
		test(`waits for approval before rendering or recording the paid welcome: ${outcome}`, async () => {
			const first = setupWelcome([pending]);
			await first.show();
			const paid = setupWelcome([], first.storage);
			const response = new DeferredPromise<{ total_count: number; organizations: CopilotSeatOrganization[] }>();
			paid.api.listCopilotSeatRequests.returns(response.p);
			paid.plan.set(paidPlan, undefined);
			await paid.show(ChatEntitlement.Business);
			const before = [paid.planContainer.textContent, paid.actions.length];
			if (outcome === 'offline') {
				await response.error(new Error('offline'));
			} else {
				await response.complete({ total_count: 1, organizations: [outcome === 'assigned' ? assigned : pending] });
			}
			await timeout(0);
			assert.deepStrictEqual([before, !!paid.planContainer.textContent, paid.actions, !!paid.container.textContent],
				[['', 0], outcome !== 'assigned', outcome === 'assigned' ? [] : [PlanNudgeAction.Shown], outcome === 'assigned']);
		});
	}

	for (const enabled of [false, true]) {
		test(`approval offers the plan's models and respects Level Up without dismissing (enabled: ${enabled})`, async () => {
			const first = setupWelcome([pending]);
			await first.show();
			const { show, configuration, plan, picker, opener, container, telemetry } = setupWelcome([assigned], first.storage);
			await configuration.setUserConfiguration(LEVEL_UP_ENABLED_SETTING_ID, enabled);
			await show(ChatEntitlement.Business);
			plan.set(paidPlan, undefined);
			const choices = container.querySelectorAll<HTMLButtonElement>('.chat-plan-welcome-choice');
			choices[1].click();
			const link = () => container.querySelector<HTMLAnchorElement>('a');
			assert.deepStrictEqual([Array.from(container.querySelectorAll('.chat-plan-welcome-facts li'), item => item.textContent),
			Array.from(choices, button => button.getAttribute('aria-label')), picker, link()?.textContent, telemetry.triggers], [
				['You now have access to Copilot Business through Octo Org.', 'Claude Opus 5.5, GPT, …'],
				['Use Claude Opus 5.5', 'Use GPT'], ['select copilot/gpt', 'open copilot/gpt'],
				enabled ? 'Level Up with Copilot' : undefined, ['config.chat.levelUp.enabled'],
			]);
			link()?.click();
			await configuration.setUserConfiguration(LEVEL_UP_ENABLED_SETTING_ID, !enabled);
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER, affectedKeys: new Set([LEVEL_UP_ENABLED_SETTING_ID]),
				change: { keys: [LEVEL_UP_ENABLED_SETTING_ID], overrides: [] }, affectsConfiguration: key => key === LEVEL_UP_ENABLED_SETTING_ID,
			});
			assert.deepStrictEqual([opener.open.args, container.querySelectorAll('a').length, container.querySelector('.chat-seat-request-status')?.textContent],
				[enabled ? [[`command:${OPEN_LEVEL_UP_COMMAND_ID}`, { allowCommands: true }]] : [], enabled ? 0 : 1, 'Seat approved']);
		});
	}

	test('approval names the plan only when it belongs to the approving organization', async () => {
		const first = setupWelcome([pending]);
		await first.show();
		const { plan, show, container } = setupWelcome([assigned], first.storage);
		await show(ChatEntitlement.Business);
		const descriptions = [other.login, undefined, org.login.toUpperCase()].map(organization => {
			plan.set({ ...paidPlan, organization }, undefined);
			return container.querySelector('.chat-plan-welcome-facts li')?.textContent;
		});
		assert.deepStrictEqual(descriptions, ['You now have access to Copilot through Octo Org.', 'You now have access to Copilot through Octo Org.', 'You now have access to Copilot Business through Octo Org.']);
	});

	test('approval only offers models the chat can select and never substitutes a same-name BYOK model', async () => {
		const first = setupWelcome([pending]);
		await first.show();
		const { models, plan, show, container, picker } = setupWelcome([assigned], first.storage);
		const gpt = models[1];
		models.splice(0, 1,
			{ identifier: 'byok/gpt', metadata: { ...gpt.metadata, isBYOK: true } },
			{ identifier: 'bridge/gpt', metadata: { ...gpt.metadata, byokModelIdentifier: 'byok/gpt' } },
			{ identifier: 'other/gpt', metadata: { ...gpt.metadata, vendor: 'other' } });
		plan.set(paidPlan, undefined);
		await show(ChatEntitlement.Business);
		const choices = container.querySelectorAll<HTMLButtonElement>('.chat-plan-welcome-choice');
		choices[0].click();
		models.splice(models.indexOf(gpt), 1);
		choices[0].click();
		assert.deepStrictEqual([Array.from(choices, button => button.textContent), picker], [['GPT'], ['select copilot/gpt', 'open copilot/gpt', 'open undefined']]);
	});

	for (const opaque of [false, true]) {
		test(`reconciles a duplicate request once and preserves its date on denial (opaque: ${opaque})`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { api, show, button, container } = setupWelcome();
			await show();
			if (opaque) {
				api.requestCopilotSeat.rejects(new RequestError('opaque redirect', 'unknown', 0));
			} else {
				api.requestCopilotSeat.resolves('alreadyPending');
			}
			api.listCopilotSeatRequests.resolves({ total_count: 1, organizations: [pending] });
			button()!.click();
			await timeout(0);
			const date = () => container.querySelector('time')?.dateTime;
			const submitted = [date(), api.listCopilotSeatRequests.callCount, api.requestCopilotSeat.callCount];
			api.listCopilotSeatRequests.resolves({ total_count: 1, organizations: [{ ...org, copilot_seat_status: 'denied' }] });
			await timeout(30 * minute + 1);
			assert.deepStrictEqual([submitted, date(), container.querySelector('.chat-seat-request-status')?.textContent], [[pending.requested_at, 2, 1], pending.requested_at, 'Declined']);
		}));
	}

	test('an opaque redirect without a matching pending request is not a success', async () => {
		const { api, show, button, container, log } = setupWelcome();
		const redirect = new RequestError('opaque redirect', 'unknown', 0);
		api.requestCopilotSeat.rejects(redirect);
		await show();
		button()!.click();
		await timeout(0);
		assert.deepStrictEqual([api.requestCopilotSeat.callCount, api.listCopilotSeatRequests.callCount, log.error.args[0][1], container.querySelector('.chat-seat-request-error a')?.textContent],
			[1, 2, redirect, 'Open Copilot Settings']);
	});

	test('logs a failed submission, links to Copilot settings and clears the error on retry', async () => {
		const { api, show, button, container, log, opener } = setupWelcome();
		const error = new Error('refused');
		api.requestCopilotSeat.onFirstCall().rejects(error);
		await show();
		button()!.click();
		await timeout(0);
		const failure = () => container.querySelector('.chat-seat-request-error');
		const link = failure()!.querySelector('a')!;
		link.click();
		assert.deepStrictEqual({
			logged: log.error.args.map(args => args[1]),
			message: failure()?.querySelector('.chat-seat-request-error-message')?.textContent,
			link: link.textContent,
			opened: opener.open.args.map(args => args[0]),
			disabled: button()?.getAttribute('aria-disabled'),
			pending: container.querySelector('.chat-seat-request-status'),
		}, {
			logged: [error],
			message: 'Couldn\'t confirm your request to Octo Org.',
			link: 'Open Copilot Settings',
			opened: ['https://github.com/settings/copilot'],
			disabled: 'false',
			pending: null,
		});
		button()!.click();
		await timeout(0);
		assert.deepStrictEqual([failure(), container.querySelector('.chat-seat-request-status')?.textContent], [null, 'Pending']);
	});
});

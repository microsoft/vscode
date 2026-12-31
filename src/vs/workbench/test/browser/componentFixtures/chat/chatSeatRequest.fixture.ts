/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ContextMenuService } from '../../../../../platform/contextview/browser/contextMenuService.js';
import { ContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IGitHubAccountClient } from '../../../../../platform/github/common/account/account.js';
import { CopilotSeatOrganization, IOrganizationsClient } from '../../../../../platform/github/common/core/organizations.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IChatWidget } from '../../../../contrib/chat/browser/chat.js';
import { IChatPlanAwarenessService } from '../../../../contrib/chat/browser/planAwareness/chatPlanAwarenessService.js';
import { ChatSeatRequestWelcome } from '../../../../contrib/chat/browser/planAwareness/chatSeatRequestWelcome.js';
import '../../../../contrib/chat/browser/planAwareness/media/chatPlanAwareness.css';
import '../../../../contrib/chat/browser/widget/media/chatViewWelcome.css';
import { ChatContextKeys } from '../../../../contrib/chat/common/actions/chatContextKeys.js';
import { ChatMode } from '../../../../contrib/chat/common/chatModes.js';
import { IChatService } from '../../../../contrib/chat/common/chatService/chatService.js';
import { ChatAgentLocation } from '../../../../contrib/chat/common/constants.js';
import { COPILOT_VENDOR_ID, ILanguageModelChatMetadata } from '../../../../contrib/chat/common/languageModels.js';
import { LEVEL_UP_ENABLED_SETTING_ID } from '../../../../contrib/chat/common/levelUp/levelUpEntryPoints.js';
import { getFlagshipModels, IPlanSummary } from '../../../../contrib/chat/common/planAwareness/chatPlanAwareness.js';
import { IWorkbenchAssignmentService } from '../../../../services/assignment/common/assignmentService.js';
import { NullWorkbenchAssignmentService } from '../../../../services/assignment/test/common/nullAssignmentService.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, IChatEntitlementService, SimulatedChatEntitlement, simulateEntitlementsData } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchGitHubService } from '../../../../services/github/common/githubService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineFlow, defineThemedFixtureGroup, FlowNode, registerWorkbenchServices, waitForFixtureDomCondition } from '../fixtureUtils.js';
import { renderChatWidget } from './chatWidget.fixture.js';

type SeatStatus = CopilotSeatOrganization['copilot_seat_status'];

const models = [
	{ name: 'Claude Sonnet 5.5', category: 'versatile' },
	{ name: 'Claude Opus 5.5', category: 'powerful' },
	{ name: 'GPT-6 Astra', category: 'powerful' },
	{ name: 'Gemini 4 Argon', category: 'powerful' },
].map(model => upcastPartial<ILanguageModelChatMetadata>({ ...model, id: model.name.toLowerCase().replaceAll(' ', '-'), family: model.name, isUserSelectable: true, vendor: COPILOT_VENDOR_ID }));
const flagships = getFlagshipModels(models, COPILOT_VENDOR_ID);

const plan: IPlanSummary = {
	paidByOrganization: true, organization: 'contoso', planName: 'Copilot Enterprise', credits: undefined,
	models: flagships.names, modelIds: flagships.ids, hasMoreModels: flagships.hasMore,
	modelFamilies: [], harnesses: [],
};

function organization(name: 'Contoso' | 'Fabrikam', status: SeatStatus): CopilotSeatOrganization {
	return {
		id: name === 'Contoso' ? 1 : 2, login: name.toLowerCase(), name,
		copilot_seat_status: status,
		requested_at: status === 'requested' || status === 'denied' ? '2026-12-10T12:00:00Z' : null,
	};
}

interface ISeatScenario {
	readonly contoso: SeatStatus;
	readonly fabrikam?: SeatStatus;
	readonly submission?: 'submitting' | 'failed';
	readonly minimal?: boolean;
}

async function renderSeatRequest({ container, disposableStore, theme, fileIconTheme }: ComponentFixtureContext, scenario: ISeatScenario): Promise<void> {
	container.style.width = '336px';
	container.style.paddingBlock = '16px';
	container.style.background = 'var(--vscode-sideBar-background)';
	const session = dom.append(container, dom.$('.interactive-session'));
	const content = dom.append(session, dom.$('.chat-welcome-content'));
	const item = dom.append(content, dom.$('.chat-welcome-content-item'));
	const entitlement = observableValue<SimulatedChatEntitlement>(container, ChatEntitlement.Free);
	const account = {
		accountId: '1', accountName: 'octocat', authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, enterprise: false, sessionId: 'fixture',
		get entitlementsData() { return simulateEntitlementsData(entitlement.get(), undefined); },
	};
	const approval = scenario.contoso === 'has_seat';
	const organizations = [organization('Contoso', approval ? 'requested' : scenario.contoso)];
	if (scenario.fabrikam) {
		organizations.push(organization('Fabrikam', scenario.fabrikam));
	}
	let failNextRequest = scenario.submission === 'failed';
	const client = upcastPartial<IOrganizationsClient>({
		listCopilotSeatRequests: async () => ({ total_count: organizations.length, organizations }),
		requestCopilotSeat: async (login, token) => {
			if (scenario.submission === 'submitting') {
				return new Promise<never>((_, reject) => disposableStore.add(token.onCancellationRequested(() => reject(new CancellationError()))));
			}
			if (failNextRequest) {
				failNextRequest = false;
				throw new Error('Simulated seat request failure');
			}
			const index = organizations.findIndex(org => org.login === login);
			if (index < 0) {
				throw new Error(`Unknown organization: ${login}`);
			}
			organizations[index] = { ...organizations[index], copilot_seat_status: 'requested', requested_at: new Date().toISOString() };
			return 'created';
		},
	});
	const services = createEditorServices(disposableStore, {
		colorTheme: theme,
		fileIconTheme,
		additionalServices: reg => {
			registerWorkbenchServices(reg);
			if (scenario.submission === 'failed') {
				reg.define(ILogService, NullLogService);
			}
			reg.define(IStorageService, InMemoryStorageService);
			reg.define(IWorkbenchAssignmentService, NullWorkbenchAssignmentService);
			const configuration = new TestConfigurationService({ [LEVEL_UP_ENABLED_SETTING_ID]: !scenario.minimal });
			disposableStore.add(configuration.onDidChangeConfigurationEmitter);
			reg.defineInstance(IConfigurationService, configuration);
			reg.definePartialInstance(IChatService, { onDidAcceptRequest: Event.None });
			reg.definePartialInstance(IHostService, { hasFocus: true, onDidChangeFocus: Event.None });
			reg.definePartialInstance(IChatEntitlementService, { entitlementObs: entitlement, simulatedEntitlementObs: constObservable(undefined), sentimentObs: constObservable({}) });
			reg.definePartialInstance(IChatPlanAwarenessService, { plan: constObservable(scenario.minimal ? undefined : plan) });
			reg.definePartialInstance(IDefaultAccountService, {
				currentDefaultAccount: account, getDefaultAccount: async () => account, onDidChangeDefaultAccount: Event.None,
				resolveGitHubUrl: path => `https://github.com/${path}`,
			});
			reg.definePartialInstance(IAuthenticationService, {
				getSessions: async () => [{ id: 'fixture', account: { id: '1', label: 'octocat' }, scopes: ['repo'], accessToken: 'fixture' }],
			});
			reg.definePartialInstance(IWorkbenchGitHubService, {
				onDidChangeDefaultClient: Event.None,
				acquireAccountApiClient: async () => upcastPartial<IGitHubAccountClient>({ organizations: client, onDidInvalidate: Event.None, dispose() { } }),
			});
			reg.define(IContextViewService, ContextViewService);
			reg.define(IContextMenuService, ContextMenuService);
			reg.definePartialInstance(ILayoutService, {
				mainContainer: container, activeContainer: container, onDidLayoutContainer: Event.None, getContainer: () => container,
			});
		},
	});
	ChatContextKeys.enabled.bindTo(services.get(IContextKeyService)).set(true);
	const widget = upcastPartial<IChatWidget>({
		location: ChatAgentLocation.Chat,
		onDidChangeViewModel: Event.None,
		focusInput() { },
		input: upcastPartial<IChatWidget['input']>({
			currentModeObs: constObservable(ChatMode.Agent),
			availableLanguageModels: models.map(metadata => ({ identifier: `copilot/${metadata.id}`, metadata })),
			getModelPickerControl: () => undefined, openModelPicker() { },
		}),
	});
	const welcome = disposableStore.add(services.createInstance(ChatSeatRequestWelcome));
	disposableStore.add(welcome.render(item, { widget, visible: constObservable(true) }));
	const waitFor = (selector: string) => waitForFixtureDomCondition(item, () => !!item.querySelector(selector), disposableStore);
	if (approval) {
		// Let the welcome remember the pending request before GitHub assigns the seat.
		await waitFor('[data-status="requested"]');
		organizations[0] = organization('Contoso', 'has_seat');
		entitlement.set(ChatEntitlement.Enterprise, undefined);
		await waitFor('[data-status="has_seat"]');
	} else if (scenario.contoso === 'requestable') {
		await waitFor('.monaco-text-button');
		if (scenario.submission) {
			item.querySelector<HTMLElement>('.monaco-text-button')!.click();
			await waitFor(scenario.submission === 'failed' ? '.chat-seat-request-error a' : '.monaco-text-button[aria-disabled="true"]');
		}
	} else {
		await waitFor(`[data-status="${scenario.contoso}"]`);
	}
}

function seat(scenario: ISeatScenario) {
	return defineComponentFixture({
		additionalThemes: scenario.submission === 'failed' || scenario.contoso === 'has_seat' ? ['darkHighContrast', 'lightHighContrast'] : undefined,
		render: context => renderSeatRequest(context, scenario),
	});
}

const states = {
	Offer: seat({ contoso: 'requestable' }),
	Submitting: seat({ contoso: 'requestable', submission: 'submitting' }),
	Failed: seat({ contoso: 'requestable', submission: 'failed' }),
	Pending: seat({ contoso: 'requested' }),
	Declined: seat({ contoso: 'denied' }),
	Approved: seat({ contoso: 'has_seat' }),
	ApprovedWithoutExtras: seat({ contoso: 'has_seat', fabrikam: 'denied', minimal: true }),
	ChooseOrganization: seat({ contoso: 'requestable', fabrikam: 'requestable' }),
	RequestedFromContoso: seat({ contoso: 'requested', fabrikam: 'requestable' }),
	RequestedFromFabrikam: seat({ contoso: 'requestable', fabrikam: 'requested' }),
	BothPending: seat({ contoso: 'requested', fabrikam: 'requested' }),
	MixedDecisions: seat({ contoso: 'requested', fabrikam: 'denied' }),
	BothDeclined: seat({ contoso: 'denied', fabrikam: 'denied' }),
	MessageSent: defineComponentFixture({
		render: context => renderChatWidget(context, {
			width: 336, height: 150, listHeight: 150, inputVisible: false,
			messages: [{ user: 'Explain this project', assistant: [{ kind: 'markdown', text: 'This project is a TypeScript web app.' }] }],
		}),
	}),
};

function explanation(title: string, text: string): FlowNode {
	return {
		title, width: 300,
		render: container => {
			container.style.padding = '16px';
			container.textContent = text;
		},
	};
}

export default defineThemedFixtureGroup({ path: 'chat/seatRequests' }, {
	...states,
	Flow: defineFlow({
		description: 'Start at empty Chat. Follow the arrows for each action or GitHub response. Requests only change local fixture data.',
		scale: 1,
		nodes: {
			start: explanation('Open an empty Chat', 'With AI enabled, Chat checks GitHub for signed-in users without a paid plan. Windows share eligibility for 24 hours. When a work plan activates, Chat checks pending requests for approval.'),
			none: explanation('No seat invitation', 'Signed out, already paid, no eligible organization or no GitHub access. A seat without a matching request is not an approval.'),
			offer: { title: 'One eligible organization', fixture: states.Offer, note: 'One click sends the request. No confirmation dialog.' },
			choose: { title: 'Several eligible organizations', fixture: states.ChooseOrganization, note: 'Use the main button for Contoso or open the dropdown to request from Fabrikam.' },
			sending: { title: 'Submitting the request', fixture: states.Submitting, note: 'The button is disabled until GitHub responds.' },
			failed: { title: 'Request not confirmed', fixture: states.Failed, note: 'Check Copilot settings on GitHub or try Request again.' },
			pending: { title: 'Waiting for an admin', fixture: states.Pending, note: 'Empty Chat checks every 30 minutes in the focused window. Errors and timeouts get one retry after five minutes, then checks stop for 24 hours.' },
			stillPending: { title: 'Next empty Chat', fixture: states.Pending, note: 'A message sent before approval does not clear the pending request.' },
			contoso: { title: 'Contoso pending', fixture: states.RequestedFromContoso, note: 'Fabrikam is still available.' },
			fabrikam: { title: 'Fabrikam pending', fixture: states.RequestedFromFabrikam, note: 'Contoso is still available.' },
			both: { title: 'Two independent requests', fixture: states.BothPending, note: 'Chat saves each organization and date on this device.' },
			mixed: { title: 'One declined, one pending', fixture: states.MixedDecisions, note: 'Chat keeps checking while Contoso is pending. A seat elsewhere does not approve this request.' },
			declined: { title: 'Request declined', fixture: states.Declined, note: 'The original request date stays visible. Sending a message does not clear the decline or enable a retry.' },
			approved: { title: 'Seat approved', fixture: states.Approved, note: 'The seat matches a saved request. Approval takes priority over other requests without erasing them.' },
			model: explanation('Pick a suggested model', 'Chat shows the most capable available model in each of up to three families. Picking one opens the model picker without dismissing the approval.'),
			guide: explanation('Open Level Up with Copilot', 'The guide opens in an editor without dismissing the approval. The link only appears when Level Up is enabled.'),
			sent: { title: 'Send a message after approval', fixture: states.MessageSent, note: 'Chat clears the approval when it accepts a user message, even in an existing chat. Other requests stay saved.' },
			minimal: { title: 'Contoso approves', fixture: states.ApprovedWithoutExtras, note: 'Without plan details and with Level Up off, only the approval appears. The next user message still clears it.' },
			declinedBoth: { title: 'Contoso also declines', fixture: states.BothDeclined, note: 'With no requests pending, periodic checks stop.' },
		},
		columns: [
			['start'],
			['none', 'offer', 'choose'],
			['sending', 'contoso', 'fabrikam'],
			['failed', 'pending', 'both'],
			['stillPending', 'declined', 'approved', 'mixed'],
			['model', 'guide', 'sent', 'minimal', 'declinedBoth'],
		],
		edges: [
			{ from: 'start', to: 'none' },
			{ from: 'start', to: 'offer' },
			{ from: 'start', to: 'choose' },
			{ from: 'offer', to: 'sending', label: 'Request' },
			{ from: 'sending', to: 'failed', label: 'Error' },
			{ from: 'sending', to: 'pending', label: 'Sent or pending' },
			{ from: 'choose', to: 'contoso', label: 'Main button' },
			{ from: 'choose', to: 'fabrikam', label: 'Pick Fabrikam' },
			{ from: 'contoso', to: 'both', label: 'Ask Fabrikam' },
			{ from: 'fabrikam', to: 'both', label: 'Ask Contoso' },
			{ from: 'both', to: 'mixed', label: 'Fabrikam declines' },
			{ from: 'both', to: 'approved', label: 'Contoso approves' },
			{ from: 'pending', to: 'stillPending', label: 'Send message' },
			{ from: 'pending', to: 'declined' },
			{ from: 'pending', to: 'approved' },
			{ from: 'mixed', to: 'minimal' },
			{ from: 'mixed', to: 'declinedBoth' },
			{ from: 'approved', to: 'model' },
			{ from: 'approved', to: 'guide' },
			{ from: 'approved', to: 'sent' },
		],
	}),
});

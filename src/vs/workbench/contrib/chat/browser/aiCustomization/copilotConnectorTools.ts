/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { getErrorMessage, isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { escapeUntrustedMarkdown, MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../../base/common/map.js';
import { waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { CopilotConnectorToolName } from '../../../../../platform/agentHost/common/copilotConnectorToolNames.js';
import { ConfirmationOptionKind } from '../../../../../platform/agentHost/common/state/protocol/channels-chat/state.js';
import { McpServerStatus } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { toCopilotConnectorTelemetryName } from '../../../../../platform/github/common/connectors/connectors.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { ChatRequestQueueKind, IChatService } from '../../common/chatService/chatService.js';
import { isAutopilotLevel } from '../../common/constants.js';
import { CopilotConnectorToolId } from '../../common/tools/copilotConnectorToolIds.js';
import { CountTokensCallback, ILanguageModelToolsService, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../common/tools/languageModelToolsService.js';
import { IChatWidgetService } from '../chat.js';
import { IAgentHostCustomizationService } from '../agentSessions/agentHost/agentHostCustomizationService.js';
import { COPILOT_AGENT_HOST_ONLY_TOOL_TAG } from '../agentSessions/agentHost/agentHostToolUtils.js';
import { CopilotConnectorConnectionStatus, CopilotConnectorConnectionStatusDetail, CopilotConnectorsError, ICopilotConnector, ICopilotConnectorsService } from './copilotConnectorsService.js';
import { ICopilotConnectorSuggestionService } from './copilotConnectorSuggestionService.js';

/** Whether connectors can be listed and suggested for the current account. */
type CopilotConnectorsAvailability = 'available' | 'signInRequired' | 'unavailable' | 'disabledByPolicy' | 'error';

/** Why a connector cannot be suggested. */
type ConnectorSuggestionBlocker = 'connected' | 'authenticationRequired' | 'connectionPending' | 'unavailable' | 'declinedByUser' | 'alreadySuggested';

type SuggestConnectorNotShownReason = ConnectorSuggestionBlocker | Exclude<CopilotConnectorsAvailability, 'available'> | 'unknownConnector' | 'ambiguousConnector' | 'missingReason' | 'autopilot' | 'noUserChoice';

type SuggestConnectorOutcome = 'connected' | 'connectFailed' | 'connectCancelled' | 'notNow' | 'dontSuggestAgain' | 'notShown';

/** What telemetry records for a suggestion: the outcome the agent received, or dismissed when a shown card got no choice. */
type SuggestionTelemetryOutcome = SuggestConnectorOutcome | 'dismissed';

const enum SuggestConnectorOption {
	Connect = 'connect',
	NotNow = 'notNow',
	DontSuggestAgain = 'dontSuggestAgain',
}

interface IConnectorCatalog {
	readonly availability: CopilotConnectorsAvailability;
	/** Explains an availability other than `available` to the agent. */
	readonly message?: string;
	readonly connectors: readonly ICopilotConnector[];
}

interface IListedConnector {
	readonly name: string;
	readonly displayName: string;
	readonly description: string;
	readonly connection: CopilotConnectorConnectionStatus;
	readonly connectionDetail?: CopilotConnectorConnectionStatusDetail;
	/** Connected, but its tools are unavailable in this session until the user authenticates it. */
	readonly authenticationRequired?: true;
	readonly canSuggest: boolean;
	readonly cannotSuggestReason?: ConnectorSuggestionBlocker;
}

interface IListConnectorsResult {
	readonly availability: CopilotConnectorsAvailability;
	/** Explains why connectors are unavailable, or what the user must do before some can be used. */
	readonly message?: string;
	readonly connectors: readonly IListedConnector[];
}

interface ISuggestConnectorResult {
	readonly outcome: SuggestConnectorOutcome;
	readonly connector?: { readonly name: string; readonly displayName: string };
	readonly reason?: SuggestConnectorNotShownReason;
	readonly message: string;
}

/** What `prepareToolInvocation` decided, kept until the matching invocation runs. */
type SuggestionDecision =
	| { readonly kind: 'show'; readonly connector: ICopilotConnector; readonly shownAt: number }
	| { readonly kind: 'notShown'; readonly reason: SuggestConnectorNotShownReason; readonly message: string; readonly connector?: ICopilotConnector };

/** What acting on the user's choice needs to know about the connector a card offered. */
type SuggestedConnector = Pick<ICopilotConnector, 'name' | 'displayName' | 'connectionStatus'>;

/** The decision an invocation acts on. A card known only from its data has no start time for telemetry. */
type InvocationDecision =
	| Extract<SuggestionDecision, { readonly kind: 'notShown' }>
	| { readonly kind: 'show'; readonly connector: SuggestedConnector; readonly shownAt?: number };

/** A shown suggestion that waits for the user's choice. Disposing it stops watching for its dismissal. */
interface IPendingSuggestion extends IDisposable {
	readonly shownAt: number;
	/** Records the suggestion as dismissed, unless it already got a choice, and stops watching it. */
	dismiss(): void;
}

type CopilotConnectorSuggestionEvent = {
	outcome: SuggestionTelemetryOutcome;
	notShownReason: string | undefined;
	connector: string;
	connectionStatus: string;
	durationMs: number;
	choiceMs: number;
};

type CopilotConnectorSuggestionClassification = {
	owner: 'benibenj';
	comment: 'Tracks agent suggestions to connect a Copilot connector and how the user responded, to measure whether suggestions lead to connected connectors.';
	outcome: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The user\'s choice on the suggestion, the result of connecting, notShown when no suggestion was shown, or dismissed when a shown suggestion got no choice because its turn was stopped or ended.' };
	notShownReason: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded reason a suggestion was not shown, such as connected, declinedByUser or alreadySuggested.' };
	connector: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Connector catalog name with the githubcopilot prefix or on the explicit allowlist, or other.' };
	connectionStatus: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Catalog connection state of the connector when the suggestion was evaluated, or none when no connector matched.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Milliseconds from showing the suggestion until the user chose and any connection finished, or until it was dismissed; 0 when no suggestion was shown.' };
	choiceMs: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Milliseconds from showing the suggestion until the user chose an option, before any connection started; -1 when no option was chosen.' };
};

const maxListedDescriptionLength = 200;
const maxReasonLength = 300;
/** How long connecting can wait on GitHub before the progress says it is waiting for the user to sign in. */
const signInHintDelay = 1000;

/**
 * Whether connectors are turned off by organization policy. The tools stay registered in that case, so
 * the agent can explain why it cannot connect a service.
 */
function isConnectorsDisabledByPolicy(configurationService: IConfigurationService): boolean {
	return configurationService.inspect<boolean>(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled).policyValue === false;
}

function truncate(value: string, maxLength: number): string {
	return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

/**
 * The conversation a tool call belongs to, used to suggest each connector at most once. Agent Host chats in one
 * session, including subagents and the revision passes of models that combine several, differ only by the
 * fragment of the session resource, so they share one conversation.
 */
function getConversation(originatingChatResource: URI | undefined, sessionResource: URI | undefined): URI | undefined {
	return (originatingChatResource ?? sessionResource)?.with({ fragment: '' });
}

/** Loads the connector catalog and classifies why it is unavailable, if it is. */
async function loadConnectorCatalog(connectorsService: ICopilotConnectorsService, configurationService: IConfigurationService, token: CancellationToken): Promise<IConnectorCatalog> {
	if (isConnectorsDisabledByPolicy(configurationService)) {
		return { availability: 'disabledByPolicy', message: 'The user\'s organization disabled Copilot connectors by policy, so no service can be connected.', connectors: [] };
	}
	try {
		const connectors = await connectorsService.getConnectors(token);
		if (connectors.length || connectorsService.connectionStateKnown) {
			return { availability: 'available', connectors };
		}
	} catch (error) {
		if (isCancellationError(error)) {
			throw error;
		}
		if (error instanceof CopilotConnectorsError && error.statusCode === 403) {
			return { availability: 'unavailable', message: error.recovery?.kind === 'sso' ? error.message : 'Copilot connectors are not available for the signed-in GitHub account.', connectors: [] };
		}
		return { availability: 'error', message: `The connector catalog could not be loaded: ${getErrorMessage(error)}`, connectors: [] };
	}
	const account = connectorsService.account;
	if (account?.enterprise) {
		return { availability: 'unavailable', message: 'Copilot connectors are not available for GitHub Enterprise accounts.', connectors: [] };
	}
	if (!account || connectorsService.authorizationRequired) {
		return { availability: 'signInRequired', message: 'The user must sign in to GitHub before connectors are available.', connectors: [] };
	}
	return { availability: 'unavailable', message: 'Copilot connectors are not available in this product or for this account.', connectors: [] };
}

/**
 * Names of the connectors whose servers in a session wait for the user to authenticate them, so their tools are
 * unavailable there. Chat shows an Authenticate prompt for each, unless VS Code is already authenticating it.
 */
function getConnectorsRequiringAuthentication(customizationService: IAgentHostCustomizationService, sessionResource: URI | undefined): ReadonlySet<string> {
	const names = new Set<string>();
	// MCP servers belong to the session, which chats in it, such as subagents, share.
	for (const server of sessionResource ? customizationService.getMcpServers(sessionResource.with({ fragment: '' })) : []) {
		if (server.connectorName && server.enabled && server.status === McpServerStatus.AuthRequired && !server.authenticating) {
			names.add(server.connectorName);
		}
	}
	return names;
}

/** Why a connector cannot be suggested right now, or `undefined` when it can. */
function getConnectorSuggestionBlocker(connector: ICopilotConnector, authenticationRequired: boolean, declinedByUser: boolean, alreadySuggested: boolean): ConnectorSuggestionBlocker | undefined {
	if (connector.connectionStatus === 'connected') {
		return authenticationRequired ? 'authenticationRequired' : 'connected';
	}
	if (connector.connectionStatus === 'pending') {
		return 'connectionPending';
	}
	if (connector.connectionStatusDetail === 'unavailable') {
		return 'unavailable';
	}
	if (declinedByUser) {
		return 'declinedByUser';
	}
	return alreadySuggested ? 'alreadySuggested' : undefined;
}

/** Lower-cased letters and digits only, so names compare regardless of spacing, case and punctuation. */
function normalizeConnectorName(value: string): string {
	return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const minimumConnectorPrefixLength = 4;

/**
 * The connectors a value names, from the most specific way of naming them that matches any: the catalog name, which
 * is unique, then the display name regardless of case, spacing and punctuation, then a display name prefix. Agents
 * often shorten a display name, such as "Microsoft Learn" for "Microsoft Learn Docs". A single match is the connector;
 * several mean the value is ambiguous.
 */
function matchConnectors(connectors: readonly ICopilotConnector[], value: string): readonly ICopilotConnector[] {
	const trimmed = value.trim();
	const normalized = normalizeConnectorName(trimmed);
	const named = connectors.find(connector => connector.name === trimmed)
		?? (normalized ? connectors.find(connector => normalizeConnectorName(connector.name) === normalized) : undefined);
	if (named || !normalized) {
		return named ? [named] : [];
	}
	const byDisplayName = connectors.filter(connector => normalizeConnectorName(connector.displayName) === normalized);
	if (byDisplayName.length || normalized.length < minimumConnectorPrefixLength) {
		return byDisplayName;
	}
	return connectors.filter(connector => normalizeConnectorName(connector.displayName).startsWith(normalized));
}

function getBlockerMessage(blocker: ConnectorSuggestionBlocker, displayName: string): string {
	switch (blocker) {
		case 'connected':
			return `${displayName} is already connected. Use its tools if you have them; a connector connected during this turn loads its tools after the turn ends.`;
		case 'authenticationRequired':
			return `${displayName} is connected, but its tools are unavailable until the user authenticates it with the Authenticate button that chat shows for it. Ask them to, and continue without it until then.`;
		case 'connectionPending':
			return `The user is already authorizing ${displayName}. Do not suggest it again.`;
		case 'unavailable':
			return `${displayName} is currently unavailable, so it cannot be connected.`;
		case 'declinedByUser':
			return `The user asked not to be offered ${displayName}. Continue without it and do not suggest it.`;
		case 'alreadySuggested':
			return `${displayName} was already suggested in this conversation. Continue without it and do not suggest it again.`;
	}
}

export class ListConnectorsTool implements IToolImpl {

	constructor(
		@ICopilotConnectorsService private readonly connectorsService: ICopilotConnectorsService,
		@ICopilotConnectorSuggestionService private readonly suggestionService: ICopilotConnectorSuggestionService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IAgentHostCustomizationService private readonly customizationService: IAgentHostCustomizationService,
	) { }

	getToolData(): IToolData {
		return {
			id: CopilotConnectorToolId.List,
			toolReferenceName: CopilotConnectorToolName.List,
			canBeReferencedInPrompt: false,
			icon: Codicon.plug,
			displayName: localize('copilotConnectors.tool.list.displayName', "List Connectors"),
			userDescription: localize('copilotConnectors.tool.list.userDescription', "List Copilot connectors and whether they are connected"),
			modelDescription: `List Copilot connectors, which bring external services such as Slack or Notion into chat, with whether each is connected, needs the user to authenticate it, and can be suggested. When you have tools from a connected connector, call them directly.`,
			source: ToolDataSource.Internal,
			when: ChatContextKeys.enabled,
			tags: [COPILOT_AGENT_HOST_ONLY_TOOL_TAG],
			runsInWorkspace: false,
			alwaysDisplayInputOutput: true,
			inputSchema: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'Optional words to filter by, such as "teams", "jira", "confluence", "outlook" or "postgres".',
					},
				},
				additionalProperties: false,
			},
		};
	}

	async prepareToolInvocation(_context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		return {
			invocationMessage: localize('copilotConnectors.tool.list.invocationMessage', "Reading connectors"),
			pastTenseMessage: localize('copilotConnectors.tool.list.pastTenseMessage', "Read connectors"),
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const catalog = await loadConnectorCatalog(this.connectorsService, this.configurationService, token);
		const conversation = getConversation(invocation.originatingChatResource, invocation.context?.sessionResource);
		const query = typeof invocation.parameters.query === 'string' ? invocation.parameters.query.toLowerCase().split(/\s+/).filter(word => word.length > 0) : [];
		const requiringAuthentication = getConnectorsRequiringAuthentication(this.customizationService, invocation.context?.sessionResource);
		const connectors = catalog.connectors
			.filter(connector => {
				const text = [connector.name, connector.displayName, connector.description, ...connector.keywords, ...connector.capabilities].join(' ').toLowerCase();
				return query.every(word => text.includes(word));
			})
			.map((connector): IListedConnector => {
				const authenticationRequired = connector.connectionStatus === 'connected' && requiringAuthentication.has(connector.name);
				const blocker = getConnectorSuggestionBlocker(connector, authenticationRequired, this.suggestionService.isDeclined(connector.name), !!conversation && this.suggestionService.wasSuggested(conversation, connector.name));
				return {
					name: connector.name,
					displayName: connector.displayName,
					description: truncate(connector.description, maxListedDescriptionLength),
					connection: connector.connectionStatus,
					...(connector.connectionStatusDetail ? { connectionDetail: connector.connectionStatusDetail } : {}),
					...(authenticationRequired ? { authenticationRequired } : {}),
					canSuggest: !blocker,
					...(blocker ? { cannotSuggestReason: blocker } : {}),
				};
			});
		const message = catalog.message ?? (connectors.some(connector => connector.authenticationRequired)
			? 'Connectors with authenticationRequired are connected, but their tools are unavailable until the user authenticates them with the Authenticate button that chat shows for them.'
			: undefined);
		const result: IListConnectorsResult = {
			availability: catalog.availability,
			...(message ? { message } : {}),
			connectors,
		};
		return {
			content: [{ kind: 'text', value: JSON.stringify(result, undefined, 2) }],
			toolResultMessage: catalog.availability !== 'available'
				? localize('copilotConnectors.tool.list.unavailable', "Connectors are unavailable")
				: connectors.length === 1
					? localize('copilotConnectors.tool.list.result.singular', "Listed 1 connector")
					: localize('copilotConnectors.tool.list.result.plural', "Listed {0} connectors", connectors.length),
		};
	}
}

export class SuggestConnectorTool extends Disposable implements IToolImpl {

	/** The decision each tool call was prepared with, so the invocation acts on the suggestion the user saw. */
	private readonly decisions = new LRUCache<string, SuggestionDecision>(50);

	/** Shown suggestions waiting for the user's choice, keyed by tool call. */
	private readonly pendingSuggestions = this._register(new DisposableMap<string, IPendingSuggestion>());

	/** Continuations waiting for the turn that connected a connector to end, keyed by chat session resource. */
	private readonly continuations = this._register(new DisposableMap<string>());

	constructor(
		@ICopilotConnectorsService private readonly connectorsService: ICopilotConnectorsService,
		@ICopilotConnectorSuggestionService private readonly suggestionService: ICopilotConnectorSuggestionService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IChatService private readonly chatService: IChatService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IAgentHostCustomizationService private readonly customizationService: IAgentHostCustomizationService,
	) {
		super();
	}

	getToolData(): IToolData {
		return {
			id: CopilotConnectorToolId.Suggest,
			toolReferenceName: CopilotConnectorToolName.Suggest,
			canBeReferencedInPrompt: false,
			icon: Codicon.plug,
			displayName: localize('copilotConnectors.tool.suggest.displayName', "Suggest Connector"),
			userDescription: localize('copilotConnectors.tool.suggest.userDescription', "Suggest connecting a service that would help with the current request"),
			modelDescription: `Offer to connect an external service, such as Slack, Notion, Work IQ, Atlassian Rovo, Figma, Linear, Azure DevOps or Supabase, when the request needs one you have no tools for. For example, when asked to share a summary with a colleague on Slack, write the summary, then suggest Slack. The user decides whether to connect, and the result reports the outcome.`,
			source: ToolDataSource.Internal,
			when: ChatContextKeys.enabled,
			tags: [COPILOT_AGENT_HOST_ONLY_TOOL_TAG],
			runsInWorkspace: false,
			requiresChatContext: true,
			canRequestPreApproval: true,
			inputSchema: {
				type: 'object',
				properties: {
					connector: {
						type: 'string',
						description: `The connector name from ${CopilotConnectorToolName.List}, or the service name, such as "Slack".`,
					},
					reason: {
						type: 'string',
						description: 'One short sentence shown to the user about what connecting lets you do now, such as "I can send this summary to Alex on Slack."',
					},
				},
				required: ['connector', 'reason'],
				additionalProperties: false,
			},
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, token: CancellationToken): Promise<IPreparedToolInvocation> {
		const conversation = getConversation(context.originatingChatResource, context.chatSessionResource);
		let decision = await this.decide(context.parameters, conversation, context.chatSessionResource, token);
		if (decision.kind === 'show' && conversation) {
			// Sibling agents can suggest the same connector at once, so reserve it before anything else awaits.
			if (this.suggestionService.wasSuggested(conversation, decision.connector.name)) {
				decision = { kind: 'notShown', reason: 'alreadySuggested', message: getBlockerMessage('alreadySuggested', decision.connector.displayName), connector: decision.connector };
			} else {
				this.suggestionService.markSuggested(conversation, decision.connector.name);
			}
		}
		this.decisions.set(context.toolCallId, decision);
		if (decision.kind === 'notShown') {
			const name = decision.connector?.displayName;
			return {
				invocationMessage: name
					? localize('copilotConnectors.tool.suggest.checking', "Checking the {0} connector", name)
					: localize('copilotConnectors.tool.suggest.checkingAny', "Checking connectors"),
			};
		}

		const { connector } = decision;
		this.watchForDismissal(context.toolCallId, connector, decision.shownAt, context.chatSessionResource, token);
		const reconnect = connector.connectionStatus === 'error';
		const reason = truncate(String(context.parameters.reason).trim(), maxReasonLength);
		return {
			invocationMessage: localize('copilotConnectors.tool.suggest.invocationMessage', "Suggesting the {0} connector", connector.displayName),
			confirmationMessages: {
				title: reconnect
					? localize('copilotConnectors.tool.suggest.reconnectTitle', "Reconnect {0}?", connector.displayName)
					: localize('copilotConnectors.tool.suggest.connectTitle', "Connect {0}?", connector.displayName),
				// The reason is written by the agent, so it is rendered as plain text without links.
				message: new MarkdownString(escapeUntrustedMarkdown(reason)),
				customOptions: [
					{
						id: SuggestConnectorOption.Connect,
						label: reconnect
							? localize('copilotConnectors.tool.suggest.reconnect', "Reconnect")
							: localize('copilotConnectors.tool.suggest.connect', "Connect"),
						kind: ConfirmationOptionKind.Approve,
					},
					{ id: SuggestConnectorOption.NotNow, label: localize('copilotConnectors.tool.suggest.notNow', "Not Now"), kind: ConfirmationOptionKind.Deny },
					{ id: SuggestConnectorOption.DontSuggestAgain, label: localize('copilotConnectors.tool.suggest.dontSuggestAgain', "Don't Suggest Again"), kind: ConfirmationOptionKind.Deny },
				],
			},
			toolSpecificData: {
				kind: 'connectorSuggestion',
				name: connector.name,
				displayName: connector.displayName,
				description: connector.description,
				icon: connector.icon,
				reason,
			},
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		// The tools service invokes the tool as soon as the user picks an option on the card.
		const choseAt = Date.now();
		const decision = await this.getInvocationDecision(invocation, token);
		if (decision.kind === 'notShown') {
			return this.finish(invocation, { outcome: 'notShown', reason: decision.reason, message: decision.message, ...toResultConnector(decision.connector) }, decision.connector, 0);
		}

		const { connector, shownAt } = decision;
		const displayName = connector.displayName;
		const elapsed = () => shownAt === undefined ? 0 : Date.now() - shownAt;
		const choiceMs = shownAt === undefined ? -1 : choseAt - shownAt;
		switch (invocation.selectedCustomButton) {
			case SuggestConnectorOption.Connect:
				break;
			case SuggestConnectorOption.NotNow:
				return this.finish(invocation, { outcome: 'notNow', ...toResultConnector(connector), message: `The user chose not to connect ${displayName} now. Continue without it and do not suggest it again in this conversation.` }, connector, elapsed(), choiceMs);
			case SuggestConnectorOption.DontSuggestAgain:
				this.suggestionService.decline(connector.name);
				return this.finish(invocation, { outcome: 'dontSuggestAgain', ...toResultConnector(connector), message: `The user asked never to be offered ${displayName} again. Continue without it and do not suggest it again.` }, connector, elapsed(), choiceMs);
			default:
				// The suggestion was approved without a choice, for example by a hook; never connect on the user's behalf.
				return this.finish(invocation, { outcome: 'notShown', reason: 'noUserChoice', ...toResultConnector(connector), message: `The user did not choose whether to connect ${displayName}. Continue without it.` }, connector, 0);
		}

		try {
			// Connecting first makes sure GitHub granted the connector permission, which can show its own sign-in prompt.
			progress.report({ message: localize('copilotConnectors.tool.suggest.connecting', "Connecting {0}", displayName) });
			const signInHint = disposableTimeout(() => progress.report({ message: localize('copilotConnectors.tool.suggest.signingIn', "Waiting for you to sign in to GitHub to connect {0}", displayName) }), signInHintDelay);
			try {
				await this.connectorsService.authorize(token);
			} finally {
				signInHint.dispose();
			}
			progress.report({ message: localize('copilotConnectors.tool.suggest.waiting', "Waiting for you to authorize {0} in your browser", displayName) });
			await this.connectorsService.connect(connector.name, token);
		} catch (error) {
			if (isCancellationError(error)) {
				return this.finish(invocation, { outcome: 'connectCancelled', ...toResultConnector(connector), message: `Connecting ${displayName} was cancelled. Continue without it and do not suggest it again in this conversation.` }, connector, elapsed(), choiceMs);
			}
			return this.finish(invocation, { outcome: 'connectFailed', ...toResultConnector(connector), message: `Connecting ${displayName} failed: ${getErrorMessage(error)} Tell the user, and do not suggest it again in this conversation.` }, connector, elapsed(), choiceMs);
		}
		const message = this.continueWhenTurnEnds(invocation.context?.sessionResource, displayName)
			? `${displayName} is connected. Its tools are expected once this turn ends, when the conversation continues automatically. End your turn now with one short sentence; do not continue the request yourself.`
			: `${displayName} is connected. Its tools load after this turn ends, so finish your response and tell the user you can continue with ${displayName} once they reply.`;
		return this.finish(invocation, { outcome: 'connected', ...toResultConnector(connector), message }, connector, elapsed(), choiceMs);
	}

	/**
	 * Records a shown suggestion that gets no choice, because its tool call was cancelled or its turn ended while the
	 * card waited, so telemetry accounts for every suggestion the user saw. A choice ends the watch.
	 */
	private watchForDismissal(toolCallId: string, connector: ICopilotConnector, shownAt: number, sessionResource: URI | undefined, token: CancellationToken): void {
		const store = new DisposableStore();
		const pending: IPendingSuggestion = {
			shownAt,
			dismiss: () => {
				if (this.pendingSuggestions.get(toolCallId) === pending) {
					this.pendingSuggestions.deleteAndDispose(toolCallId);
					this.logSuggestion('dismissed', undefined, connector, Date.now() - shownAt, -1);
				}
			},
			dispose: () => store.dispose(),
		};
		this.pendingSuggestions.set(toolCallId, pending);
		store.add(token.onCancellationRequested(() => pending.dismiss()));
		const response = sessionResource ? this.chatService.getSession(sessionResource)?.lastRequest?.response : undefined;
		if (response?.isIncomplete.get()) {
			const cancellation = new CancellationTokenSource();
			store.add(toDisposable(() => cancellation.dispose(true)));
			waitForState(response.isIncomplete, incomplete => !incomplete, undefined, cancellation.token).then(() => pending.dismiss(), () => { });
		}
	}

	override dispose(): void {
		// Once the tool is gone, for example because suggestions were turned off, a waiting card can't get a choice.
		for (const pending of [...this.pendingSuggestions.values()]) {
			pending.dismiss();
		}
		super.dispose();
	}

	/**
	 * The decision an invocation acts on. A shown card carries the connector it offers, so the user's choice applies
	 * even when the cached decision was evicted while the card waited.
	 */
	private async getInvocationDecision(invocation: IToolInvocation, token: CancellationToken): Promise<InvocationDecision> {
		const prepared = this.decisions.get(invocation.callId);
		this.decisions.delete(invocation.callId);
		const shownAt = this.pendingSuggestions.get(invocation.callId)?.shownAt;
		this.pendingSuggestions.deleteAndDispose(invocation.callId);
		const card = invocation.toolSpecificData?.kind === 'connectorSuggestion' ? invocation.toolSpecificData : undefined;
		if (!card) {
			return prepared ?? this.decide(invocation.parameters, getConversation(invocation.originatingChatResource, invocation.context?.sessionResource), invocation.context?.sessionResource, token);
		}
		if (prepared?.kind === 'show' && prepared.connector.name === card.name) {
			return prepared;
		}
		const connectionStatus = this.connectorsService.connectors.find(connector => connector.name === card.name)?.connectionStatus ?? 'unknown';
		return { kind: 'show', connector: { name: card.name, displayName: card.displayName, connectionStatus }, shownAt };
	}

	/**
	 * A connector connected during a turn only loads its tools once that turn ends, because the agent host applies
	 * connector changes before the next turn starts. So when the turn ends, continue the conversation with a notice
	 * that the connector is connected. Returns whether a continuation was scheduled.
	 */
	private continueWhenTurnEnds(sessionResource: URI | undefined, displayName: string): boolean {
		const model = sessionResource ? this.chatService.getSession(sessionResource) : undefined;
		const request = model?.lastRequest;
		const response = request?.response;
		if (!sessionResource || !model || !request || !response?.isIncomplete.get()) {
			return false;
		}
		const key = sessionResource.toString();
		const store = new DisposableStore();
		const cancellation = store.add(new CancellationTokenSource());
		store.add(toDisposable(() => cancellation.cancel()));
		store.add(model.onDidDispose(() => this.continuations.deleteAndDispose(key)));
		this.continuations.set(key, store);
		// `isIncomplete`, unlike the model's `requestInProgress`, stays true while the turn waits on a confirmation.
		waitForState(response.isIncomplete, incomplete => !incomplete, undefined, cancellation.token).then(async () => {
			if (this.continuations.get(key) === store) {
				this.continuations.deleteAndDispose(key);
			}
			// Leave the conversation to the user when they stopped the turn, it failed, or they already sent something else.
			if (model.lastRequest !== request || response.isCanceled || response.result?.errorDetails || model.getPendingRequests().length > 0) {
				return;
			}
			// The chat service releases the finished request just after its response completes, so queue rather than
			// send: the queue sends once the session is free, which is immediately or right after that release.
			// Connected doesn't mean its tools are ready: the host can still defer loading them or need the user to
			// authenticate. So the notice only confirms the connection, and the agent checks its tools.
			await this.chatService.sendRequest(sessionResource, `<system_notification>\n${displayName} is now connected. If you have its tools now, continue with the previous request. Otherwise tell the user that its tools aren't available yet.\n</system_notification>`, {
				isSystemInitiated: true,
				systemInitiatedLabel: localize('copilotConnectors.continuation', "{0} is now connected", displayName),
				userSelectedModelId: request.modelId,
				userSelectedModelConfiguration: request.modelConfiguration,
				modeInfo: request.modeInfo,
				agentIdSilent: response.agent?.id,
				queue: ChatRequestQueueKind.Queued,
			});
		}).catch(error => {
			if (!isCancellationError(error)) {
				onUnexpectedError(error);
			}
		});
		return true;
	}

	private async decide(parameters: Record<string, unknown>, conversation: URI | undefined, sessionResource: URI | undefined, token: CancellationToken): Promise<SuggestionDecision> {
		const requested = typeof parameters.connector === 'string' ? parameters.connector : '';
		const catalog = await loadConnectorCatalog(this.connectorsService, this.configurationService, token);
		if (catalog.availability !== 'available') {
			return { kind: 'notShown', reason: catalog.availability, message: catalog.message ?? 'Copilot connectors are unavailable.' };
		}
		const matches = matchConnectors(catalog.connectors, requested);
		if (matches.length > 1) {
			return { kind: 'notShown', reason: 'ambiguousConnector', message: `"${requested}" matches several connectors: ${matches.map(match => `${match.name} (${match.displayName})`).join(', ')}. Call ${CopilotConnectorToolName.Suggest} again with the name of the one that helps.` };
		}
		const connector = matches.at(0);
		if (!connector) {
			return { kind: 'notShown', reason: 'unknownConnector', message: `No connector matches "${requested}". Use ${CopilotConnectorToolName.List} to find a connector name, and do not suggest services that have no connector.` };
		}
		const authenticationRequired = connector.connectionStatus === 'connected' && getConnectorsRequiringAuthentication(this.customizationService, sessionResource).has(connector.name);
		const blocker = getConnectorSuggestionBlocker(connector, authenticationRequired, this.suggestionService.isDeclined(connector.name), !!conversation && this.suggestionService.wasSuggested(conversation, connector.name));
		if (blocker) {
			return { kind: 'notShown', reason: blocker, message: getBlockerMessage(blocker, connector.displayName), connector };
		}
		if (typeof parameters.reason !== 'string' || !parameters.reason.trim()) {
			return { kind: 'notShown', reason: 'missingReason', message: 'Provide a short reason that says what connecting lets you do for the current request.', connector };
		}
		if (this.isInAutopilot(sessionResource)) {
			return { kind: 'notShown', reason: 'autopilot', message: `The chat runs in Autopilot, which does not stop to ask the user, so no suggestion was shown. If ${connector.displayName} would help, mention in your final response that the user can connect it.`, connector };
		}
		return { kind: 'show', connector, shownAt: Date.now() };
	}

	/**
	 * Whether the chat runs in Autopilot, where a card would block the turn. The user can switch the picker to
	 * Autopilot during a request, so the live level of this chat's own widget counts too. Another chat's widget
	 * says nothing about this one, so without a widget only the request's level counts.
	 */
	private isInAutopilot(sessionResource: URI | undefined): boolean {
		if (!sessionResource) {
			return false;
		}
		const requestLevel = this.chatService.getSession(sessionResource)?.getRequests().at(-1)?.modeInfo?.permissionLevel;
		const widget = this.chatWidgetService.getWidgetBySessionResource(sessionResource);
		return isAutopilotLevel(requestLevel) || isAutopilotLevel(widget?.input.currentModeInfo.permissionLevel);
	}

	private finish(invocation: IToolInvocation, result: ISuggestConnectorResult, connector: SuggestedConnector | undefined, durationMs: number, choiceMs = -1): IToolResult {
		this.logSuggestion(result.outcome, result.outcome === 'notShown' ? result.reason : undefined, connector, durationMs, choiceMs);
		const output = JSON.stringify(result, undefined, 2);
		const name = connector?.displayName;
		return {
			content: [{ kind: 'text', value: output }],
			toolResultMessage: getSuggestionResultMessage(result.outcome, name),
			toolResultDetails: {
				input: JSON.stringify(invocation.parameters, undefined, 2),
				output: [{ type: 'embed', isText: true, mimeType: 'application/json', value: output }],
			},
		};
	}

	private logSuggestion(outcome: SuggestionTelemetryOutcome, notShownReason: string | undefined, connector: SuggestedConnector | undefined, durationMs: number, choiceMs: number): void {
		this.telemetryService.publicLog2<CopilotConnectorSuggestionEvent, CopilotConnectorSuggestionClassification>('copilotConnectors.suggestion', {
			outcome,
			notShownReason,
			connector: toCopilotConnectorTelemetryName(connector?.name),
			connectionStatus: connector?.connectionStatus ?? 'none',
			durationMs,
			choiceMs,
		});
	}
}

function toResultConnector(connector: SuggestedConnector | undefined): Pick<ISuggestConnectorResult, 'connector'> {
	return connector ? { connector: { name: connector.name, displayName: connector.displayName } } : {};
}

function getSuggestionResultMessage(outcome: SuggestConnectorOutcome, displayName: string | undefined): string {
	if (!displayName) {
		return localize('copilotConnectors.tool.suggest.result.noConnector', "Didn't suggest a connector");
	}
	switch (outcome) {
		case 'connected':
			return localize('copilotConnectors.tool.suggest.result.connected', "Connected {0}", displayName);
		case 'connectFailed':
			return localize('copilotConnectors.tool.suggest.result.connectFailed', "Couldn't connect {0}", displayName);
		case 'connectCancelled':
			return localize('copilotConnectors.tool.suggest.result.connectCancelled', "Cancelled connecting {0}", displayName);
		case 'notNow':
			return localize('copilotConnectors.tool.suggest.result.notNow', "Didn't connect {0}", displayName);
		case 'dontSuggestAgain':
			return localize('copilotConnectors.tool.suggest.result.dontSuggestAgain', "Won't suggest {0} again", displayName);
		case 'notShown':
			return localize('copilotConnectors.tool.suggest.result.notShown', "Didn't suggest {0}", displayName);
	}
}

/**
 * Registers the connector tools while connector suggestions are enabled, and either connectors are enabled or an
 * organization policy turns them off, so the agent can explain why a service cannot be connected.
 */
export class CopilotConnectorToolsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.copilotConnectorTools';

	private readonly registrations = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILanguageModelToolsService private readonly toolsService: ILanguageModelToolsService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.update();
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled)
				|| event.affectsConfiguration(CustomizationMarketplaceConfiguration.CopilotConnectorSuggestionsEnabled)) {
				this.update();
			}
		}));
	}

	private update(): void {
		const offered = this.configurationService.getValue<boolean>(CustomizationMarketplaceConfiguration.CopilotConnectorSuggestionsEnabled) === true
			&& (this.configurationService.getValue<boolean>(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled) === true
				|| isConnectorsDisabledByPolicy(this.configurationService));
		if (offered === !!this.registrations.value) {
			return;
		}
		if (!offered) {
			this.registrations.clear();
			return;
		}
		const store = new DisposableStore();
		for (const tool of [this.instantiationService.createInstance(ListConnectorsTool), store.add(this.instantiationService.createInstance(SuggestConnectorTool))]) {
			store.add(this.toolsService.registerTool(tool.getToolData(), tool));
		}
		this.registrations.value = store;
	}
}

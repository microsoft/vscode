/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { createCommandUri, MarkdownString } from '../../../../../base/common/htmlContent.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../../base/common/map.js';
import { Schemas } from '../../../../../base/common/network.js';
import { IReader, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { StopWatch } from '../../../../../base/common/stopwatch.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { getEntryAddress, IRemoteAgentHostService, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { DevContainerEngine, isDevContainerEngine } from '../../../../../platform/agentHost/common/devContainerAgentHost.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { bindContextKey } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ToolDeniedReason } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { CountTokensCallback, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { isAgentHostProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { DevContainerAgentHostEnabledSettingId, DevContainerEnvironmentsEnabledSettingId, DevContainerHandoffEnabledSettingId, DevContainerWslcEnabledSettingId, DevContainerAppleContainerEnabledSettingId, ICreatedDevContainerEnvironment, IDevContainerAgentHostService, isDevContainerAppleContainerEnabled, isDevContainerHandoffEnabled, isDevContainerWslcEnabled, LocalDevContainerEnvironmentHost } from '../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { DevContainerHostKind, getDevContainerHostKindOfAddress, getDevContainerSourceEntry } from '../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/devContainerSource.js';
import { IRemoteSessionService, IRemoteSessionWorkspace } from '../../../remoteSessions/common/remoteSessions.js';

export const CreateDevContainerToolId = 'vscode_create_dev_container';

/** Whether a host can run Dev Containers now, so agents are offered the tool only then. */
const DevContainerHostAvailableContext = new RawContextKey<boolean>('sessions.devContainerHostAvailable', false, localize('sessions.devContainerHostAvailable', "Whether this computer or a connected SSH, Tunnel, or WSL host can run Dev Containers"));

/** Opens the log of the Dev Container environment whose Sessions provider ID is the argument. */
export const ShowDevContainerEnvironmentLogCommandId = 'sessions.devContainer.showEnvironmentLog';

CommandsRegistry.registerCommand(ShowDevContainerEnvironmentLogCommandId, async (accessor, providerId: unknown) => {
	const provider = typeof providerId === 'string' ? accessor.get(ISessionsProvidersService).getProvider(providerId) : undefined;
	if (provider && isAgentHostProvider(provider)) {
		await provider.showConnectionLog?.();
	}
});

/** A message that opens the environment's log when clicked. */
function logLink(providerId: string, label: string): MarkdownString {
	return new MarkdownString('', { isTrusted: { enabledCommands: [ShowDevContainerEnvironmentLogCommandId] } })
		.appendLink(createCommandUri(ShowDevContainerEnvironmentLogCommandId, providerId).toString(), label, localize('createDevContainer.showLog', "Show Dev Container Log"));
}

function creatingMessage(hostLabel: string): string {
	return localize('createDevContainer.invocation', "Creating Dev Container on {0}", hostLabel);
}

/** Identifies a tool call: agents choose call IDs, so different chats can use the same one. */
function approvalKey(chatResource: URI | undefined, callId: string): string {
	return JSON.stringify([chatResource?.toString() ?? null, callId]);
}

/** How long to wait until a new Dev Container can start sessions, so the next tool call can start one there. */
const READY_TIMEOUT_MS = 30_000;
const READY_POLL_MS = 500;

/** Why a call of the tool failed, which telemetry reports. */
type DevContainerHandoffFailure = 'disabled' | 'invalidInput' | 'noHost' | 'hostRequired' | 'hostUnavailable' | 'engineDisabled' | 'notPrepared' | 'cancelled' | 'create' | 'workspaceUnavailable' | 'other';

/** An error of the tool whose cause telemetry reports. */
class DevContainerHandoffError extends Error {
	constructor(message: string, readonly failure: DevContainerHandoffFailure) {
		super(message);
	}
}

type DevContainerHandoffEvent = {
	status: 'created' | 'notReady' | 'failed' | 'declined';
	failureCategory: DevContainerHandoffFailure | undefined;
	engineRequested: boolean;
	engine: DevContainerEngine | undefined;
	hostKind: DevContainerHostKind | undefined;
	durationMs: number | undefined;
};

type DevContainerHandoffClassification = {
	owner: 'chrmarti';
	comment: 'Reports how calls of the create_dev_container agent tool, which creates a Dev Container environment to continue a task in, ended, including calls whose confirmation the user declined, to understand how agents hand off work to Dev Containers. Not reported when the request is cancelled while the confirmation is shown.';
	status: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'created (the container can start sessions), notReady (the container exists, but could not start sessions in time), failed or declined (the user declined or skipped the confirmation, so no container was created).' };
	failureCategory: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Fixed identifier of why a failed call failed: disabled, invalidInput, noHost (no host can run Dev Containers), hostRequired (this computer cannot run them and the agent named no host), hostUnavailable (the requested or confirmed host cannot run them now), engineDisabled (WSL containers were requested while new Dev Containers cannot use them), notPrepared (the confirmed call is no longer known), cancelled, create (creating or connecting the container failed, see vscodeAgents.devContainer/connect), workspaceUnavailable (the container reported no workspace folder) or other.' };
	engineRequested: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the agent requested a container engine, which it does only when the user asked for one.' };
	engine: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The container engine of the created container: docker, wslc (WSL containers) or appleContainer (Apple container). Not set when no container was created.' };
	hostKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where the container is created, or would have been for declined calls: local (this computer), ssh, tunnel or wsl. Not set when no host was resolved.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Milliseconds from the start of the confirmed call until the container could start sessions, or until the call gave up or failed. Not set for calls that failed before their confirmation or were declined.' };
};

function isEngineRequested(parameters: unknown): boolean {
	return typeof parameters === 'object' && parameters !== null && Reflect.get(parameters, 'engine') !== undefined;
}

function getHandoffFailure(error: unknown, fallback: DevContainerHandoffFailure): DevContainerHandoffFailure {
	return isCancellationError(error) ? 'cancelled' : error instanceof DevContainerHandoffError ? error.failure : fallback;
}

interface IDevContainerHost {
	/** `local` or a host ID from `list_agent_hosts`. */
	readonly id: string;
	readonly label: string;
	readonly address: string;
}

/**
 * Creates a Dev Container environment, the same as the create action of Remote Environments, so an agent
 * can continue work inside it with `create_remote_session`.
 */
export class CreateDevContainerTool implements IToolImpl {

	/**
	 * The host and engine that the user approved for each tool call, so a changed default cannot move the container elsewhere,
	 * and the kind of that host, which telemetry reports when the user declines the call.
	 */
	private readonly approvedCalls = new LRUCache<string, { readonly hostId: string; readonly hostKind: DevContainerHostKind | undefined; readonly engine: DevContainerEngine | undefined }>(100);

	constructor(
		@IDevContainerAgentHostService private readonly devContainerService: IDevContainerAgentHostService,
		@ISessionsProvidersService private readonly providersService: ISessionsProvidersService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustService: IWorkspaceTrustManagementService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ISessionsManagementService private readonly sessionsService: ISessionsManagementService,
		@IRemoteSessionService private readonly remoteSessionService: IRemoteSessionService,
		@IRemoteAgentHostService private readonly remoteAgentHostService: IRemoteAgentHostService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
	) { }

	getToolData(): IToolData {
		return {
			id: CreateDevContainerToolId,
			toolReferenceName: 'create_dev_container',
			displayName: localize('createDevContainer.displayName', "Create Dev Container"),
			userDescription: localize('createDevContainer.userDescription', "Create a Dev Container with an agent host running inside"),
			modelDescription: 'Create a Linux Dev Container from the Ubuntu base image with an agent host running inside, on this computer or on a connected SSH, Tunnel, or WSL host with Docker, WSL containers or Apple container. Use when work should continue in an isolated container. The container persists, keeps its files in a container volume, and is listed in Remote Environments, where the user can delete it. `host` defaults to the host this session runs on (for a session in a Dev Container, the host that runs that container), or to this computer when that host cannot run Dev Containers. Returns the container\'s `hostId` and its empty `workspace` folder once it can start sessions; to continue there, call create_remote_session with that `hostId` and `workspace: { uri: workspace, isolation: "folder" }`. `engine` is the container engine that runs it, `docker`, `wslc` (WSL containers) or `appleContainer` (Apple\'s `container` CLI), whose CLI on that host lists and inspects it. When `status` is `notReady`, the container exists but cannot start sessions yet: follow its `guidance` instead of creating another. Building can take minutes. Normal approval applies. Each call creates another container, so do not retry a failed creation without addressing its error.',
			source: ToolDataSource.Internal,
			icon: Codicon.remoteExplorer,
			when: ContextKeyExpr.and(
				ChatContextKeys.enabled,
				ContextKeyExpr.equals(`config.${RemoteAgentHostsEnabledSettingId}`, true),
				ContextKeyExpr.equals(`config.${DevContainerAgentHostEnabledSettingId}`, true),
				ContextKeyExpr.equals(`config.${DevContainerEnvironmentsEnabledSettingId}`, true),
				ContextKeyExpr.equals(`config.${DevContainerHandoffEnabledSettingId}`, true),
				DevContainerHostAvailableContext,
			),
			runsInWorkspace: false,
			canBeReferencedInPrompt: false,
			// Calls from a background chat wait for a chat to confirm them instead of opening a window-wide dialog.
			canRequestPreApproval: true,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				properties: {
					host: { type: 'string', description: '`local` for this computer, or the exact ID of an SSH, Tunnel, or WSL host from list_agent_hosts. Omit to use the host this session runs on.' },
					engine: { type: 'string', enum: ['docker', 'wslc', 'appleContainer'], description: 'The container engine, `docker`, `wslc` (WSL containers) or `appleContainer` (Apple container on macOS), only when the user asked for one. Omit to use the user\'s configured engine.' },
				},
			},
		};
	}

	/**
	 * Keeps the context key of the tool's `when` clause set while {@link getHosts} has a host. Hosts become known
	 * asynchronously, as engines are detected and hosts connect. Calls made while the tool was still offered fail with `noHost`.
	 */
	bindHostAvailableContext(contextKeyService: IContextKeyService): IDisposable {
		const providersChanged = observableSignalFromEvent(this, this.providersService.onDidChangeProviders);
		return bindContextKey(DevContainerHostAvailableContext, contextKeyService, reader => {
			providersChanged.read(reader);
			return this.getHosts(reader).length > 0;
		});
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const chatResource = context.originatingChatResource ?? context.chatSessionResource;
		let host: IDevContainerHost | undefined;
		let engine: DevContainerEngine | undefined;
		try {
			host = this.resolveHost(context.parameters, chatResource);
			engine = this.resolveEngine(context.parameters);
		} catch (error) {
			this.reportHandoff({ status: 'failed', failureCategory: getHandoffFailure(error, 'other'), engineRequested: isEngineRequested(context.parameters), engine: undefined, hostKind: host && this.getHostKind(host), durationMs: undefined });
			throw error;
		}
		this.approvedCalls.set(approvalKey(chatResource, context.toolCallId), { hostId: host.id, hostKind: this.getHostKind(host), engine });
		return {
			invocationMessage: creatingMessage(host.label),
			pastTenseMessage: localize('createDevContainer.past', "Created Dev Container on {0}", host.label),
			confirmationMessages: {
				title: localize('createDevContainer.confirmationTitle', "Create Dev Container?"),
				message: new MarkdownString().appendText(engine
					? localize('createDevContainer.confirmationWithEngine', "Create a Dev Container from the Ubuntu base image on {0} with {1}? It keeps its files in a container volume until you delete it in Remote Environments.", host.label, engine === 'wslc' ? localize('createDevContainer.wslc', "WSL containers") : engine === 'appleContainer' ? 'Apple container' : 'Docker')
					: localize('createDevContainer.confirmation', "Create a Dev Container from the Ubuntu base image on {0}? It keeps its files in a container volume until you delete it in Remote Environments.", host.label)),
			},
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const stopWatch = StopWatch.create(false);
		let host: IDevContainerHost | undefined;
		let environment: ICreatedDevContainerEnvironment | undefined;
		// What the call was doing, for errors without a cause of their own.
		let stage: DevContainerHandoffFailure = 'other';
		const report = (status: DevContainerHandoffEvent['status'], failureCategory?: DevContainerHandoffFailure) => this.reportHandoff({
			status,
			failureCategory,
			engineRequested: isEngineRequested(invocation.parameters),
			engine: environment?.engine,
			hostKind: host && this.getHostKind(host),
			durationMs: stopWatch.elapsed(),
		});
		try {
			const approved = this.getApprovedCall(approvalKey(invocation.originatingChatResource ?? invocation.context?.sessionResource, invocation.callId));
			host = approved.host;
			const engine = approved.engine;
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			stage = 'create';
			environment = await this.devContainerService.createEnvironment(host.address, {
				origin: 'agentTool',
				// The user is not asked for the engine: the call might run in a background chat, and they confirmed it already.
				promptForEngine: false,
				...(engine ? { engine } : {}),
				// Building the container can take minutes; like the Dev Container session preparation, its message opens the log.
				onWillConnect: created => progress.report({ message: logLink(created.providerId, creatingMessage(approved.host.label)) }),
			});
			stage = 'other';
			const provider = this.providersService.getProvider(environment.providerId);
			if (!environment.workspaceUri || !provider) {
				throw new DevContainerHandoffError(localize('createDevContainer.workspaceUnavailable', "The Dev Container was created, but its workspace folder is not available. It is listed in Remote Environments."), 'workspaceUnavailable');
			}
			// The folder is new and empty, and the user confirmed creating it; sessions require a trusted workspace.
			await this.workspaceTrustService.setUrisTrust([environment.workspaceUri], true);
			const rejections = await this.whenSessionsCanStart(environment.providerId, { uri: environment.workspaceUri, isolation: 'folder' }, token);
			report(rejections.length ? 'notReady' : 'created');
			const result = {
				status: rejections.length ? 'notReady' : 'created',
				hostId: environment.providerId,
				label: provider.label,
				workspace: environment.workspaceUri.toString(),
				createdOn: { id: host.id, label: host.label },
				// The agent cannot tell the engine when the user's setting or a fallback chose it, e.g. to look with `wslc ps` rather than `docker ps`.
				...(environment.engine ? { engine: environment.engine } : {}),
				...(rejections.length ? {
					reasons: rejections,
					guidance: 'The container exists and is listed in Remote Environments, but cannot start sessions yet. Do not create another container. Wait briefly, then call create_remote_session with this hostId and workspace; if it still fails, report the reasons to the user.',
				} : {}),
			};
			return {
				content: [{ kind: 'text', value: JSON.stringify(result) }],
				toolResultMessage: logLink(environment.providerId, rejections.length
					? localize('createDevContainer.notReady', "Created {0} on {1}, not yet ready for sessions", provider.label, host.label)
					: localize('createDevContainer.result', "Created {0} on {1}", provider.label, host.label)),
			};
		} catch (error) {
			report('failed', getHandoffFailure(error, stage));
			throw error;
		}
	}

	handleConfirmationDenied(invocation: IToolInvocation, reason: ToolDeniedReason): void {
		const key = approvalKey(invocation.originatingChatResource ?? invocation.context?.sessionResource, invocation.callId);
		const declined = this.approvedCalls.get(key);
		this.approvedCalls.delete(key);
		if (declined && reason.source === 'user') {
			this.reportHandoff({ status: 'declined', failureCategory: undefined, engineRequested: isEngineRequested(invocation.parameters), engine: undefined, hostKind: declined.hostKind, durationMs: undefined });
		}
	}

	private reportHandoff(event: DevContainerHandoffEvent): void {
		this.telemetryService.publicLog2<DevContainerHandoffEvent, DevContainerHandoffClassification>('vscodeAgents.devContainer/handoff', event);
	}

	private getHostKind(host: IDevContainerHost): DevContainerHostKind | undefined {
		return getDevContainerHostKindOfAddress(host.address, this.remoteAgentHostService);
	}

	/**
	 * Waits until `create_remote_session` can start a session in the workspace, and returns why it cannot
	 * when that takes too long. Readiness combines the host's connection, agents, session types and
	 * language models, which change through different events, so this polls.
	 */
	private async whenSessionsCanStart(hostId: string, workspace: IRemoteSessionWorkspace, token: CancellationToken): Promise<readonly string[]> {
		const deadline = Date.now() + READY_TIMEOUT_MS;
		let rejections = this.remoteSessionService.getHostRejections(hostId, workspace);
		while (rejections.length && Date.now() < deadline) {
			await timeout(READY_POLL_MS, token);
			rejections = this.remoteSessionService.getHostRejections(hostId, workspace);
		}
		return rejections;
	}

	/** The host and engine that the user approved in the confirmation of the call, if the host can still run Dev Containers. */
	private getApprovedCall(key: string): { readonly host: IDevContainerHost; readonly engine: DevContainerEngine | undefined } {
		const approvedCall = this.approvedCalls.get(key);
		this.approvedCalls.delete(key);
		if (!isDevContainerHandoffEnabled(this.configurationService)) {
			throw new DevContainerHandoffError(localize('createDevContainer.disabled', "Creating Dev Containers is disabled in the settings. Do not call this tool again unless the user enables it."), 'disabled');
		}
		if (approvedCall === undefined) {
			throw new DevContainerHandoffError(localize('createDevContainer.notPrepared', "The Dev Container was not created because the host of its confirmation is no longer known. Call the tool again."), 'notPrepared');
		}
		this.ensureEngineEnabled(approvedCall.engine);
		const hosts = this.getHosts();
		const approved = hosts.find(host => host.id === approvedCall.hostId);
		if (!approved) {
			throw new DevContainerHandoffError(localize('createDevContainer.approvedHostUnavailable', "The Dev Container was not created: the approved host {0} can no longer run Dev Containers. Available hosts: {1}", approvedCall.hostId, JSON.stringify(hosts.map(({ id, label }) => ({ id, label })))), 'hostUnavailable');
		}
		return { host: approved, engine: approvedCall.engine };
	}

	/** The container engine that the agent passes when the user asked for one. */
	private resolveEngine(parameters: unknown): DevContainerEngine | undefined {
		const engine: unknown = typeof parameters === 'object' && parameters !== null ? Reflect.get(parameters, 'engine') : undefined;
		if (engine !== undefined && !isDevContainerEngine(engine)) {
			throw new DevContainerHandoffError(localize('createDevContainer.invalidEngine', "{0} must be {1}, {2} or {3}.", 'engine', 'docker', 'wslc', 'appleContainer'), 'invalidInput');
		}
		this.ensureEngineEnabled(engine);
		return engine;
	}

	/** Throws when new Dev Containers cannot use the engine, also when that changed after the user confirmed the call. */
	private ensureEngineEnabled(engine: DevContainerEngine | undefined): void {
		if (engine === 'wslc' && !isDevContainerWslcEnabled(this.configurationService)) {
			throw new DevContainerHandoffError(localize('createDevContainer.wslcDisabled', "New Dev Containers cannot use WSL containers (wslc) while {0} is disabled. Do not call this tool again with this engine; tell the user to enable {0} or to choose another engine.", DevContainerWslcEnabledSettingId), 'engineDisabled');
		}
		if (engine === 'appleContainer' && !isDevContainerAppleContainerEnabled(this.configurationService)) {
			throw new DevContainerHandoffError(localize('createDevContainer.appleContainerDisabled', "New Dev Containers cannot use Apple container (appleContainer) while {0} is disabled. Do not call this tool again with this engine; tell the user to enable {0} or to choose another engine.", DevContainerAppleContainerEnabledSettingId), 'engineDisabled');
		}
	}

	private resolveHost(parameters: unknown, chatResource: URI | undefined): IDevContainerHost {
		if (!isDevContainerHandoffEnabled(this.configurationService)) {
			throw new DevContainerHandoffError(localize('createDevContainer.disabled', "Creating Dev Containers is disabled in the settings. Do not call this tool again unless the user enables it."), 'disabled');
		}
		if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters) || Object.keys(parameters).some(key => key !== 'host' && key !== 'engine')) {
			throw new DevContainerHandoffError(localize('createDevContainer.invalidInput', "The input must be an object with optional {0} and {1} strings.", 'host', 'engine'), 'invalidInput');
		}
		const requested: unknown = Reflect.get(parameters, 'host');
		if (requested !== undefined && (typeof requested !== 'string' || !requested)) {
			throw new DevContainerHandoffError(localize('createDevContainer.invalidHost', "{0} must be a non-empty string.", 'host'), 'invalidInput');
		}
		const hosts = this.getHosts();
		const wslcEnabled = isDevContainerWslcEnabled(this.configurationService);
		// Apple's container only runs on macOS, where WSLc is not available.
		const appleContainerEnabled = isMacintosh && isDevContainerAppleContainerEnabled(this.configurationService);
		if (!hosts.length) {
			// The tool is not offered without hosts, but a call can race with the last host disappearing.
			throw new DevContainerHandoffError(appleContainerEnabled
				? localize('createDevContainer.noHostsWithAppleContainer', "No host can run Dev Containers. Do not call this tool again until the user has fixed this: tell them to start Docker or install Apple container on this computer, or to connect to an SSH, Tunnel, or WSL host that has Docker.")
				: wslcEnabled
					? localize('createDevContainer.noHosts', "No host can run Dev Containers. Do not call this tool again until the user has fixed this: tell them to start Docker or install WSL containers on this computer, or to connect to an SSH, Tunnel, or WSL host that has Docker.")
					: localize('createDevContainer.noHostsWithoutWslc', "No host can run Dev Containers. Do not call this tool again until the user has fixed this: tell them to start Docker on this computer, or to connect to an SSH, Tunnel, or WSL host that has Docker."), 'noHost');
		}
		const sessionHostAddress = requested === undefined ? this.getSessionHostAddress(chatResource) : undefined;
		const host = requested !== undefined ? hosts.find(host => host.id === requested)
			: (sessionHostAddress !== undefined ? hosts.find(host => host.address === sessionHostAddress) : undefined)
			?? hosts.find(host => host.id === LocalDevContainerEnvironmentHost);
		if (!host) {
			const available = JSON.stringify(hosts.map(({ id, label }) => ({ id, label })));
			throw requested !== undefined
				? new DevContainerHandoffError(localize('createDevContainer.unknownHost', "Dev Containers cannot be created on {0} now. Available hosts: {1}", requested, available), 'hostUnavailable')
				: new DevContainerHandoffError(appleContainerEnabled
					? localize('createDevContainer.hostRequiredWithAppleContainer', "Neither Docker nor Apple container is available on this computer. Hosts that can run Dev Containers: {0}. Call this tool again only with `host` set to one of their IDs, or tell the user to start Docker or install Apple container on this computer.", available)
					: wslcEnabled
						? localize('createDevContainer.hostRequired', "Neither Docker nor WSL containers are available on this computer. Hosts that can run Dev Containers: {0}. Call this tool again only with `host` set to one of their IDs, or tell the user to start Docker or install WSL containers on this computer.", available)
						: localize('createDevContainer.hostRequiredWithoutWslc', "Docker is not available on this computer. Hosts that can run Dev Containers: {0}. Call this tool again only with `host` set to one of their IDs, or tell the user to start Docker on this computer.", available), 'hostRequired');
		}
		return host;
	}

	/**
	 * The address of the host that the invoking session runs on, as in {@link IDevContainerHost.address}. For a
	 * session in a Dev Container, that is the host that runs the container.
	 */
	private getSessionHostAddress(chatResource: URI | undefined): string | undefined {
		const session = chatResource && (this.sessionsService.getSessionForChatResource(chatResource)?.session ?? this.sessionsService.getSession(chatResource));
		if (!session) {
			return undefined;
		}
		if (session.providerId === LOCAL_AGENT_HOST_PROVIDER_ID) {
			return LocalDevContainerEnvironmentHost;
		}
		const provider = this.providersService.getProvider(session.providerId);
		if (!provider || !isAgentHostProvider(provider)) {
			return undefined;
		}
		if (provider.devContainerEnvironmentHost) {
			return provider.devContainerEnvironmentHost;
		}
		// The Dev Container of a folder runs on the host of the folder.
		const sourceWorkspace = provider.devContainerSourceWorkspace;
		if (sourceWorkspace) {
			if (sourceWorkspace.scheme === Schemas.file) {
				return LocalDevContainerEnvironmentHost;
			}
			const entry = getDevContainerSourceEntry(sourceWorkspace, this.remoteAgentHostService);
			return entry && getEntryAddress(entry);
		}
		return provider.remoteAddress;
	}

	/** This computer first, then the connected hosts that can run Dev Containers now, as in Remote Environments. */
	private getHosts(reader?: IReader): IDevContainerHost[] {
		const addresses = this.devContainerService.environmentHosts.read(reader);
		const hosts: IDevContainerHost[] = [];
		if (addresses.has(LocalDevContainerEnvironmentHost)) {
			hosts.push({ id: LocalDevContainerEnvironmentHost, label: localize('createDevContainer.thisComputer', "This Computer"), address: LocalDevContainerEnvironmentHost });
		}
		for (const provider of this.providersService.getProviders()) {
			if (isAgentHostProvider(provider) && provider.remoteAddress && addresses.has(provider.remoteAddress)) {
				hosts.push({ id: provider.id, label: provider.label, address: provider.remoteAddress });
			}
		}
		return hosts;
	}
}

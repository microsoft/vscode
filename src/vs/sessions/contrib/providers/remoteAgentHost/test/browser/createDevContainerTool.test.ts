/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { createCommandUri, MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { isMacintosh } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { agentHostAuthority } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { IRemoteAgentHostService, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { ITelemetryData, ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceTrustManagementService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { ChatContextKeys } from '../../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ToolConfirmKind, ToolDeniedReason } from '../../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ISessionsProvidersChangeEvent, ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IAgentHostSessionsProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsProvider } from '../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ISessionsManagementService } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { DevContainerAgentHostEnabledSettingId, DevContainerEnvironmentsEnabledSettingId, DevContainerHandoffEnabledSettingId, DevContainerWslcEnabledSettingId, DevContainerAppleContainerEnabledSettingId, ICreatedDevContainerEnvironment, IDevContainerAgentHostService, IDevContainerEnvironmentCreateOptions, LocalDevContainerEnvironmentHost } from '../../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { IChat, ISession } from '../../../../../../workbench/services/sessions/common/session.js';
import { IRemoteSessionService } from '../../../../remoteSessions/common/remoteSessions.js';
import { CreateDevContainerTool, ShowDevContainerEnvironmentLogCommandId } from '../../browser/createDevContainerTool.js';

suite('CreateDevContainerTool', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const workspaceUri = URI.parse('vscode-agent-host://container/file/-/workspaces/dev-container');
	/** The chat that invokes the tool, in a session of the provider named by its path. */
	const chatOn = (providerId: string) => URI.from({ scheme: 'agent-host-copilot', path: `/${providerId}`, fragment: 'chat' });
	/** The tool's progress and result messages open the environment's log. */
	const logLink = (label: string) => ({
		value: `[${label}](${createCommandUri(ShowDevContainerEnvironmentLogCommandId, 'agenthost-container').toString()} "Show Dev Container Log")`,
		isTrusted: { enabledCommands: [ShowDevContainerEnvironmentLogCommandId] },
	});
	const asLink = (message: unknown) => message instanceof MarkdownString ? { value: message.value, isTrusted: message.isTrusted } : message;

	function setup(options: { readonly hosts?: readonly string[]; readonly handoff?: boolean; readonly wslc?: boolean; readonly appleContainer?: boolean; readonly createFailure?: Error } = {}) {
		const configuration = new TestConfigurationService({
			[RemoteAgentHostsEnabledSettingId]: true,
			[DevContainerAgentHostEnabledSettingId]: true,
			[DevContainerEnvironmentsEnabledSettingId]: true,
			[DevContainerHandoffEnabledSettingId]: options.handoff ?? true,
			[DevContainerWslcEnabledSettingId]: options.wslc ?? true,
			[DevContainerAppleContainerEnabledSettingId]: options.appleContainer ?? false,
		});
		const container = upcastPartial<IAgentHostSessionsProvider>({
			id: 'agenthost-container',
			label: 'Dev Container',
			remoteAddress: 'devcontainer:1',
			devContainerEnvironmentHost: 'ssh:build',
		});
		const providers = [
			upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-build', label: 'Build', remoteAddress: 'ssh:build' }),
			upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-other', label: 'Other', remoteAddress: 'ssh:other' }),
			container,
			// Dev Containers of folders on Build and on this computer.
			upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-build-folder', label: 'app Dev Container (Build)', remoteAddress: 'devcontainer:2', devContainerSourceWorkspace: URI.parse(`vscode-agent-host://${agentHostAuthority('ssh:build')}/file/-/src/app`) }),
			upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-local-folder', label: 'app Dev Container', remoteAddress: 'devcontainer:3', devContainerSourceWorkspace: URI.file('/src/app') }),
		];
		const created: string[] = [];
		const createdEngines: { readonly origin?: string; readonly engine?: string; readonly promptForEngine?: boolean }[] = [];
		const trusted: string[] = [];
		const readinessChecks: string[] = [];
		const events: { readonly eventName: string; readonly data: unknown }[] = [];
		let rejections: readonly string[] = ['No usable agents have been advertised.'];
		const environmentHosts = observableValue<ReadonlySet<string>>('hosts', new Set(options.hosts ?? [LocalDevContainerEnvironmentHost, 'ssh:build']));
		const providersChanged = store.add(new Emitter<ISessionsProvidersChangeEvent>());
		const devContainerService = upcastPartial<IDevContainerAgentHostService>({
			environmentHosts,
			createEnvironment: async (sourceAddress: string, createOptions: IDevContainerEnvironmentCreateOptions): Promise<ICreatedDevContainerEnvironment> => {
				created.push(sourceAddress);
				createdEngines.push({ origin: createOptions.origin, engine: createOptions.engine, promptForEngine: createOptions.promptForEngine });
				if (options.createFailure) {
					throw options.createFailure;
				}
				const environment = { address: 'devcontainer:1', sourceAddress, providerId: container.id };
				createOptions.onWillConnect?.(environment);
				// Without a requested engine, the user's setting or a fallback chooses one, here WSLc.
				return { ...environment, workspaceUri, engine: createOptions.engine ?? 'wslc' };
			},
		});
		const tool = new CreateDevContainerTool(
			devContainerService,
			upcastPartial<ISessionsProvidersService>({
				onDidChangeProviders: providersChanged.event,
				getProviders: () => providers,
				getProvider: <T extends ISessionsProvider>(id: string) => providers.find(provider => provider.id === id) as ISessionsProvider | undefined as T | undefined,
			}),
			upcastPartial<IWorkspaceTrustManagementService>({ setUrisTrust: async uris => { trusted.push(...uris.map(uri => uri.toString())); } }),
			configuration,
			upcastPartial<ISessionsManagementService>({
				getSessionForChatResource: resource => ({ session: upcastPartial<ISession>({ providerId: resource.path.slice(1) }), chat: upcastPartial<IChat>({ resource }) }),
				getSession: () => undefined,
			}),
			upcastPartial<IRemoteSessionService>({
				getHostRejections: (hostId, workspace) => {
					readinessChecks.push(`${hostId} ${workspace.uri.toString()} ${workspace.isolation}`);
					return rejections;
				},
			}),
			upcastPartial<IRemoteAgentHostService>({
				configuredEntries: [{ name: 'Build', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:build', hostName: 'build' } }],
			}),
			upcastPartial<ITelemetryService>({ publicLog2: (eventName: string, data?: ITelemetryData) => { events.push({ eventName, data }); } }),
		);
		const becomeReady = () => { rejections = []; };
		const disconnect = (address: string) => environmentHosts.set(new Set([...environmentHosts.get()].filter(host => host !== address)), undefined);
		return { tool, configuration, created, createdEngines, trusted, readinessChecks, events, becomeReady, disconnect, environmentHosts, providers, providersChanged };
	}

	async function prepare(tool: CreateDevContainerTool, parameters: unknown, originatingChatResource?: URI) {
		try {
			const prepared = await tool.prepareToolInvocation({ toolCallId: 'prepare', parameters, chatSessionResource: undefined, originatingChatResource }, CancellationToken.None);
			return prepared.invocationMessage;
		} catch (error) {
			return { error: (error as Error).message };
		}
	}

	/** Invokes the tool like the tools service does, after preparing the call to confirm it. */
	async function confirmAndInvoke(tool: CreateDevContainerTool, parameters: Record<string, unknown>, originatingChatResource: URI | undefined, report: (message: unknown) => void = () => { }) {
		await tool.prepareToolInvocation({ toolCallId: 'call', parameters, chatSessionResource: undefined, originatingChatResource }, CancellationToken.None);
		return tool.invoke({ callId: 'call', toolId: tool.getToolData().id, parameters, originatingChatResource, context: undefined }, async () => 0, { report: step => report(step.message) }, CancellationToken.None);
	}

	test('is offered to agents only while this computer or a connected host can run Dev Containers, which becomes known after startup', () => {
		const { tool, configuration, environmentHosts, providers, providersChanged } = setup({ hosts: [] });
		const contextKeyService = store.add(new ContextKeyService(configuration));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		store.add(tool.bindHostAvailableContext(contextKeyService));
		const offered = () => contextKeyService.contextMatchesRules(tool.getToolData().when);
		const beforeDetection = offered();
		environmentHosts.set(new Set([LocalDevContainerEnvironmentHost]), undefined);
		const detectedHere = offered();
		// A host counts once its provider is registered, as for the host IDs the tool accepts.
		environmentHosts.set(new Set(['ssh:new']), undefined);
		const withoutProvider = offered();
		const provider = upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-new', label: 'New', remoteAddress: 'ssh:new' });
		providers.push(provider);
		providersChanged.fire({ added: [provider], removed: [] });
		const connected = offered();
		environmentHosts.set(new Set(), undefined);
		assert.deepStrictEqual({ beforeDetection, detectedHere, withoutProvider, connected, noneLeft: offered() }, {
			beforeDetection: false,
			detectedHere: true,
			withoutProvider: false,
			connected: true,
			noneLeft: false,
		});
	});

	test('resolves this computer by default, remote hosts by their list_agent_hosts ID, and explains unavailable hosts', async () => {
		const { tool } = setup();
		const onlyRemotes = setup({ hosts: ['ssh:build', 'ssh:other'] });
		assert.deepStrictEqual({
			default: await prepare(tool, {}),
			local: await prepare(tool, { host: 'local' }),
			remote: await prepare(tool, { host: 'agenthost-build' }),
			unavailable: await prepare(tool, { host: 'agenthost-other' }),
			ambiguous: await prepare(onlyRemotes.tool, {}),
			onlyRemote: await prepare(setup({ hosts: ['ssh:build'] }).tool, {}),
			noHosts: await prepare(setup({ hosts: [] }).tool, {}),
			disabled: await prepare(setup({ handoff: false }).tool, {}),
			invalid: await prepare(tool, { host: 'local', image: 'alpine' }),
		}, {
			default: 'Creating Dev Container on This Computer',
			local: 'Creating Dev Container on This Computer',
			remote: 'Creating Dev Container on Build',
			unavailable: { error: 'Dev Containers cannot be created on agenthost-other now. Available hosts: [{"id":"local","label":"This Computer"},{"id":"agenthost-build","label":"Build"}]' },
			ambiguous: { error: 'Neither Docker nor WSL containers are available on this computer. Hosts that can run Dev Containers: [{"id":"agenthost-build","label":"Build"},{"id":"agenthost-other","label":"Other"}]. Call this tool again only with `host` set to one of their IDs, or tell the user to start Docker or install WSL containers on this computer.' },
			// A remote host is only used when requested or when the session runs there.
			onlyRemote: { error: 'Neither Docker nor WSL containers are available on this computer. Hosts that can run Dev Containers: [{"id":"agenthost-build","label":"Build"}]. Call this tool again only with `host` set to one of their IDs, or tell the user to start Docker or install WSL containers on this computer.' },
			// The tool is not offered without hosts, but a call can race with the last host disappearing.
			noHosts: { error: 'No host can run Dev Containers. Do not call this tool again until the user has fixed this: tell them to start Docker or install WSL containers on this computer, or to connect to an SSH, Tunnel, or WSL host that has Docker.' },
			disabled: { error: 'Creating Dev Containers is disabled in the settings. Do not call this tool again unless the user enables it.' },
			invalid: { error: 'The input must be an object with optional host and engine strings.' },
		});
	});

	test('defaults to the host that the invoking session runs on, when that host can run Dev Containers', async () => {
		const { tool } = setup();
		assert.deepStrictEqual({
			remoteSession: await prepare(tool, {}, chatOn('agenthost-build')),
			containerSession: await prepare(tool, {}, chatOn('agenthost-container')),
			remoteFolderContainerSession: await prepare(tool, {}, chatOn('agenthost-build-folder')),
			localFolderContainerSession: await prepare(tool, {}, chatOn('agenthost-local-folder')),
			localSession: await prepare(tool, {}, chatOn(LOCAL_AGENT_HOST_PROVIDER_ID)),
			hostWithoutDocker: await prepare(tool, {}, chatOn('agenthost-other')),
			requestedHost: await prepare(tool, { host: 'local' }, chatOn('agenthost-build')),
		}, {
			remoteSession: 'Creating Dev Container on Build',
			containerSession: 'Creating Dev Container on Build',
			remoteFolderContainerSession: 'Creating Dev Container on Build',
			localFolderContainerSession: 'Creating Dev Container on This Computer',
			localSession: 'Creating Dev Container on This Computer',
			hostWithoutDocker: 'Creating Dev Container on This Computer',
			requestedHost: 'Creating Dev Container on This Computer',
		});
	});

	test('creates nothing when the approved host can no longer run Dev Containers, instead of using another host', async () => {
		const { tool, created, disconnect } = setup();
		const originatingChatResource = chatOn('agenthost-build');
		await tool.prepareToolInvocation({ toolCallId: 'call', parameters: {}, chatSessionResource: undefined, originatingChatResource }, CancellationToken.None);
		disconnect('ssh:build');
		const error = await tool.invoke({ callId: 'call', toolId: tool.getToolData().id, parameters: {}, originatingChatResource, context: undefined }, async () => 0, { report: () => { } }, CancellationToken.None).then(() => undefined, (error: Error) => error.message);
		assert.deepStrictEqual({ error, created }, {
			error: 'The Dev Container was not created: the approved host agenthost-build can no longer run Dev Containers. Available hosts: [{"id":"local","label":"This Computer"}]',
			created: [],
		});
	});

	test('keeps the approved host of each chat when chats use the same call ID, and creates nothing for a call it did not confirm', async () => {
		const { tool, created, becomeReady } = setup();
		becomeReady();
		const invoke = (callId: string, originatingChatResource: URI) => tool.invoke({ callId, toolId: tool.getToolData().id, parameters: {}, originatingChatResource, context: undefined }, async () => 0, { report: () => { } }, CancellationToken.None).then(() => 'created', (error: Error) => error.message);
		await tool.prepareToolInvocation({ toolCallId: 'call', parameters: {}, chatSessionResource: undefined, originatingChatResource: chatOn('agenthost-build') }, CancellationToken.None);
		await tool.prepareToolInvocation({ toolCallId: 'call', parameters: {}, chatSessionResource: undefined, originatingChatResource: chatOn(LOCAL_AGENT_HOST_PROVIDER_ID) }, CancellationToken.None);
		assert.deepStrictEqual({
			build: await invoke('call', chatOn('agenthost-build')),
			local: await invoke('call', chatOn(LOCAL_AGENT_HOST_PROVIDER_ID)),
			again: await invoke('call', chatOn('agenthost-build')),
			created,
		}, {
			build: 'created',
			local: 'created',
			again: 'The Dev Container was not created because the host of its confirmation is no longer known. Call the tool again.',
			created: ['ssh:build', LocalDevContainerEnvironmentHost],
		});
	});

	test('creates the environment, trusts its new workspace, and returns what create_remote_session needs once it can start sessions there', () => runWithFakedTimers({}, async () => {
		const { tool, created, trusted, readinessChecks, becomeReady } = setup();
		const reported: unknown[] = [];
		const result = confirmAndInvoke(tool, {}, chatOn('agenthost-build'), message => reported.push(message));
		await timeout(0);
		const beforeReady = { created: [...created], trusted: [...trusted], readinessChecks: [...readinessChecks] };
		becomeReady();
		const response = await result;
		const check = `agenthost-container ${workspaceUri.toString()} folder`;
		assert.deepStrictEqual({ beforeReady, readinessChecks, reported: reported.map(asLink), content: response.content, message: asLink(response.toolResultMessage) }, {
			beforeReady: { created: ['ssh:build'], trusted: [workspaceUri.toString()], readinessChecks: [check] },
			readinessChecks: [check, check],
			reported: [logLink('Creating Dev Container on Build')],
			content: [{
				kind: 'text', value: JSON.stringify({
					status: 'created',
					hostId: 'agenthost-container',
					label: 'Dev Container',
					workspace: workspaceUri.toString(),
					createdOn: { id: 'agenthost-build', label: 'Build' },
					engine: 'wslc',
				}),
			}],
			message: logLink('Created Dev Container on Build'),
		});
	}));

	test('reports a container that cannot start sessions in time as not ready, with its IDs and recovery guidance', () => runWithFakedTimers({ maxTaskCount: 200 }, async () => {
		const { tool } = setup();
		const response = await confirmAndInvoke(tool, { host: 'local' }, undefined);
		const content = response.content[0];
		assert.deepStrictEqual({ result: content.kind === 'text' ? JSON.parse(content.value) : content, message: asLink(response.toolResultMessage) }, {
			result: {
				status: 'notReady',
				hostId: 'agenthost-container',
				label: 'Dev Container',
				workspace: workspaceUri.toString(),
				createdOn: { id: 'local', label: 'This Computer' },
				engine: 'wslc',
				reasons: ['No usable agents have been advertised.'],
				guidance: 'The container exists and is listed in Remote Environments, but cannot start sessions yet. Do not create another container. Wait briefly, then call create_remote_session with this hostId and workspace; if it still fails, report the reasons to the user.',
			},
			message: logLink('Created Dev Container on This Computer, not yet ready for sessions'),
		});
	}));

	test('creates containers without asking for the engine, with the engine the user asked for, which the confirmation names', async () => {
		const { tool, createdEngines, becomeReady } = setup();
		becomeReady();
		const confirmation = async (parameters: Record<string, unknown>) => {
			try {
				const prepared = await tool.prepareToolInvocation({ toolCallId: 'confirm', parameters, chatSessionResource: undefined, originatingChatResource: undefined }, CancellationToken.None);
				const message = prepared.confirmationMessages?.message;
				// appendText escapes spaces.
				return (typeof message === 'string' ? message : message?.value)?.replace(/&nbsp;/g, ' ');
			} catch (error) {
				return { error: (error as Error).message };
			}
		};
		assert.deepStrictEqual({
			configured: await confirmation({}),
			requested: await confirmation({ engine: 'wslc' }),
			invalid: await confirmation({ engine: 'podman' }),
		}, {
			configured: 'Create a Dev Container from the Ubuntu base image on This Computer? It keeps its files in a container volume until you delete it in Remote Environments.',
			requested: 'Create a Dev Container from the Ubuntu base image on This Computer with WSL containers? It keeps its files in a container volume until you delete it in Remote Environments.',
			invalid: { error: 'engine must be docker, wslc or appleContainer.' },
		});
		await confirmAndInvoke(tool, {}, undefined);
		await confirmAndInvoke(tool, { engine: 'wslc' }, undefined);
		// The pick of `ask` could interrupt the user while the agent's chat runs in the background.
		assert.deepStrictEqual(createdEngines, [{ origin: 'agentTool', engine: undefined, promptForEngine: false }, { origin: 'agentTool', engine: 'wslc', promptForEngine: false }]);
	});

	test('creates nothing with WSL containers while new Dev Containers cannot use them, also once confirmed, and suggests only Docker for missing hosts', async () => {
		const { tool, configuration, created, becomeReady } = setup();
		becomeReady();
		const parameters = { engine: 'wslc' };
		await tool.prepareToolInvocation({ toolCallId: 'call', parameters, chatSessionResource: undefined, originatingChatResource: undefined }, CancellationToken.None);
		await configuration.setUserConfiguration(DevContainerWslcEnabledSettingId, false);
		const confirmed = await tool.invoke({ callId: 'call', toolId: tool.getToolData().id, parameters, originatingChatResource: undefined, context: undefined }, async () => 0, { report: () => { } }, CancellationToken.None)
			.then(() => 'created', error => ({ error: (error as Error).message }));
		const disabled = { error: 'New Dev Containers cannot use WSL containers (wslc) while chat.agentHost.devContainer.wslc.enabled is disabled. Do not call this tool again with this engine; tell the user to enable chat.agentHost.devContainer.wslc.enabled or to choose another engine.' };
		assert.deepStrictEqual({
			confirmed,
			requested: await prepare(tool, { engine: 'wslc' }),
			docker: await prepare(tool, { engine: 'docker' }),
			onlyRemote: await prepare(setup({ hosts: ['ssh:build'], wslc: false }).tool, {}),
			noHosts: await prepare(setup({ hosts: [], wslc: false }).tool, {}),
			created,
		}, {
			confirmed: disabled,
			requested: disabled,
			docker: 'Creating Dev Container on This Computer',
			onlyRemote: { error: 'Docker is not available on this computer. Hosts that can run Dev Containers: [{"id":"agenthost-build","label":"Build"}]. Call this tool again only with `host` set to one of their IDs, or tell the user to start Docker on this computer.' },
			noHosts: { error: 'No host can run Dev Containers. Do not call this tool again until the user has fixed this: tell them to start Docker on this computer, or to connect to an SSH, Tunnel, or WSL host that has Docker.' },
			created: [],
		});
	});

	test('reports how calls end, the host and engine of their container, and how long until it could start sessions', () => runWithFakedTimers({ maxTaskCount: 200 }, async () => {
		const ready = setup();
		ready.becomeReady();
		await confirmAndInvoke(ready.tool, { host: 'agenthost-build', engine: 'docker' }, undefined);
		const notReady = setup();
		await confirmAndInvoke(notReady.tool, {}, undefined);
		const failing = setup({ createFailure: new Error('Docker failed') });
		await assert.rejects(confirmAndInvoke(failing.tool, {}, undefined), /Docker failed/);
		const noHosts = setup({ hosts: [] });
		await prepare(noHosts.tool, { engine: 'wslc' });
		const eventName = 'vscodeAgents.devContainer/handoff';
		assert.deepStrictEqual([...ready.events, ...notReady.events, ...failing.events, ...noHosts.events], [
			{ eventName, data: { status: 'created', failureCategory: undefined, engineRequested: true, engine: 'docker', hostKind: 'ssh', durationMs: 0 } },
			{ eventName, data: { status: 'notReady', failureCategory: undefined, engineRequested: false, engine: 'wslc', hostKind: 'local', durationMs: 30_000 } },
			{ eventName, data: { status: 'failed', failureCategory: 'create', engineRequested: false, engine: undefined, hostKind: 'local', durationMs: 0 } },
			// Calls can fail before their confirmation, e.g., when no host can run Dev Containers.
			{ eventName, data: { status: 'failed', failureCategory: 'noHost', engineRequested: true, engine: undefined, hostKind: undefined, durationMs: undefined } },
		]);
	}));

	test('reports calls whose confirmation the user declined once, with the host of the confirmation', async () => {
		const { tool, events, created } = setup();
		const decline = async (callId: string, parameters: Record<string, unknown>, ...reasons: ToolDeniedReason[]) => {
			await tool.prepareToolInvocation({ toolCallId: callId, parameters, chatSessionResource: undefined, originatingChatResource: undefined }, CancellationToken.None);
			for (const reason of reasons) {
				tool.handleConfirmationDenied({ callId, toolId: tool.getToolData().id, parameters, context: undefined }, reason);
			}
		};
		await decline('skipped', { host: 'agenthost-build', engine: 'docker' }, { type: ToolConfirmKind.Skipped, source: 'user' }, { type: ToolConfirmKind.Skipped, source: 'user' });
		await decline('denied', { host: 'local' }, { type: ToolConfirmKind.Denied, source: 'user' });
		// Not declined by the user: the request was cancelled, or a hook denied the call.
		await decline('cancelled', {}, { type: ToolConfirmKind.Denied });
		await decline('hook', {}, { type: ToolConfirmKind.Denied, source: 'hook' });
		const eventName = 'vscodeAgents.devContainer/handoff';
		assert.deepStrictEqual({ events, created }, {
			events: [
				{ eventName, data: { status: 'declined', failureCategory: undefined, engineRequested: true, engine: undefined, hostKind: 'ssh', durationMs: undefined } },
				{ eventName, data: { status: 'declined', failureCategory: undefined, engineRequested: false, engine: undefined, hostKind: 'local', durationMs: undefined } },
			],
			created: [],
		});
	});

	test('creates Dev Containers with Apple container only while new Dev Containers can use it, and suggests it for missing hosts on macOS', async () => {
		const { tool, configuration, createdEngines, becomeReady } = setup();
		becomeReady();
		const parameters = { engine: 'appleContainer' };
		const off = await prepare(tool, parameters);
		await configuration.setUserConfiguration(DevContainerAppleContainerEnabledSettingId, true);
		const on = await prepare(tool, parameters);
		await confirmAndInvoke(tool, parameters, undefined);
		assert.deepStrictEqual({
			off,
			on,
			createdEngines,
			onlyRemote: await prepare(setup({ hosts: ['ssh:build'], appleContainer: true }).tool, {}),
			noHosts: await prepare(setup({ hosts: [], appleContainer: true }).tool, {}),
		}, {
			off: { error: 'New Dev Containers cannot use Apple container (appleContainer) while chat.agentHost.devContainer.appleContainer.enabled is disabled. Do not call this tool again with this engine; tell the user to enable chat.agentHost.devContainer.appleContainer.enabled or to choose another engine.' },
			on: 'Creating Dev Container on This Computer',
			createdEngines: [{ origin: 'agentTool', engine: 'appleContainer', promptForEngine: false }],
			// Apple container only runs on macOS.
			onlyRemote: { error: isMacintosh ? 'Neither Docker nor Apple container is available on this computer. Hosts that can run Dev Containers: [{"id":"agenthost-build","label":"Build"}]. Call this tool again only with `host` set to one of their IDs, or tell the user to start Docker or install Apple container on this computer.' : 'Neither Docker nor WSL containers are available on this computer. Hosts that can run Dev Containers: [{"id":"agenthost-build","label":"Build"}]. Call this tool again only with `host` set to one of their IDs, or tell the user to start Docker or install WSL containers on this computer.' },
			noHosts: { error: isMacintosh ? 'No host can run Dev Containers. Do not call this tool again until the user has fixed this: tell them to start Docker or install Apple container on this computer, or to connect to an SSH, Tunnel, or WSL host that has Docker.' : 'No host can run Dev Containers. Do not call this tool again until the user has fixed this: tell them to start Docker or install WSL containers on this computer, or to connect to an SSH, Tunnel, or WSL host that has Docker.' },
		});
	});

	test('guides the agent to continue with create_remote_session and not to retry blindly', () => {
		const { tool } = setup();
		const description = tool.getToolData().modelDescription;
		assert.deepStrictEqual({
			continuesWithRemoteSession: description.includes('call create_remote_session with that `hostId` and `workspace: { uri: workspace, isolation: "folder" }`'),
			persists: description.includes('listed in Remote Environments, where the user can delete it'),
			noBlindRetry: description.includes('do not retry a failed creation without addressing its error'),
		}, { continuesWithRemoteSession: true, persists: true, noBlindRetry: true });
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { remoteAgentHostSessionTypeId } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { AGENT_HOST_SCHEME, agentHostAuthority } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { cloudSandboxAddress, CloudSandboxRequestError } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IMissionControlEnvironmentService, IMissionControlHost, MissionControlConnectBlockedError, MissionControlConnectBlockedReason } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { PathStyle } from '../../../../../../platform/agentHost/common/state/protocol/common/commands.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { EditorActivation, IEditorOptions } from '../../../../../../platform/editor/common/editor.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationHandle, INotificationService, IPromptChoice, Severity } from '../../../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService, IWorkspaceFoldersChangeEvent, toWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { ErrorPlaceholderEditor } from '../../../../../browser/parts/editor/editorPlaceholder.js';
import { IVisibleEditorPane } from '../../../../../common/editor.js';
import { EditorInput } from '../../../../../common/editor/editorInput.js';
import { IAgentHostFileSystemService } from '../../../../../services/agentHost/common/agentHostFileSystemService.js';
import { IEditorGroup } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IPreferencesService } from '../../../../../services/preferences/common/preferences.js';
import { GitHubEnvironmentWorkspaceService } from '../../../browser/remoteAgentHost/gitHubEnvironmentWorkspaceConnector.js';
import { ChatSessionsExtensions, IAsyncChatSessionActivationRegistry } from '../../../common/chatSessionsService.js';

const environmentId = '8c27c272-c3b5-4bdb-8e6f-c7638669f52b';
const address = cloudSandboxAddress(environmentId);
const authority = agentHostAuthority(address);
/** The longest pause, with jitter, before a retry without Retry-After. */
const MAX_TRANSIENT_DELAY_MS = 1_250;

function folderUri(path: string, folderAuthority = authority): URI {
	return URI.from({ scheme: AGENT_HOST_SCHEME, authority: folderAuthority, path });
}

function host(status: string): IMissionControlHost {
	return { id: environmentId, name: 'Harbor environment', kind: 'user-local', status };
}

suite('GitHubEnvironmentWorkspaceService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const start = [`reserve ${authority} 90000`, `connect ${environmentId}`];
	const cacheLabel = `cacheLabel ${authority} Harbor environment \\`;
	const refresh = ['command workbench.files.action.refreshFilesExplorer', `reloadConfiguration ${folderUri('/C:/Users/me/repo')}`];
	const reconnect = ['closeNotification', ...start, cacheLabel, ...refresh];

	test('does not own connections in the Agents window, on web, or for managed sandboxes', () => {
		const configuredEntries: IRemoteAgentHostEntry[] = [{
			name: 'Managed sandbox',
			connection: { type: RemoteAgentHostEntryType.CloudSandbox, environmentId, address },
		}];
		const contexts = [fixture({ isSessionsWindow: true }), fixture({ isWeb: true }), fixture({ configuredEntries })];
		for (const context of contexts) {
			context.setFolders([folderUri('/another')]);
		}
		assert.deepStrictEqual(contexts.map(context => context.log), [[], [], []]);
	});

	test('opens a remote workspace file before its folders are known and reuses its connection', async () => {
		const reload = new DeferredPromise<void>();
		const context = fixture({ folders: [], configuration: folderUri('/project.code-workspace'), reload });
		await context.succeed();
		const admittedWhileReading = context.service.isConnected(authority);
		context.setFolders([folderUri('/project')]);
		await reload.complete();
		const connected = await context.service.whenConnected(authority, CancellationToken.None);
		assert.deepStrictEqual({ admittedWhileReading, connected, log: context.log }, {
			admittedWhileReading: false,
			connected: true,
			log: [...start, `reloadConfiguration ${ConfigurationTarget.WORKSPACE}`, cacheLabel],
		});
	});

	test('does not admit a connection lost while reading the workspace file', async () => {
		const reload = new DeferredPromise<void>();
		const context = fixture({ folders: [], configuration: folderUri('/project.code-workspace'), reload });
		await context.succeed();
		context.setStatus(RemoteAgentHostConnectionStatus.disconnected);
		await reload.complete();
		const connected = await context.service.whenConnected(authority, CancellationToken.None);
		assert.deepStrictEqual({ connected, released: context.disposedAuthorityRegistrations }, { connected: false, released: [authority] });
	});

	test('connects once to the environment of the window\'s folders and remembers its label', async () => {
		const context = fixture({
			folders: [
				folderUri('/C:/Users/me/repo'),
				folderUri('/C:/Users/me/other'),
				folderUri('/home/me/repo', agentHostAuthority('tunnel:abc')),
				URI.file('/local/repo'),
			],
		});
		const connected = context.service.whenConnected(authority, CancellationToken.None);
		await context.succeed();
		assert.deepStrictEqual({ log: context.log, connected: await connected }, { log: [...start, cacheLabel], connected: true });
	});

	test('registers the filesystem authority before exposing the connection and releases it on disconnect', async () => {
		const context = fixture();
		const connected = context.service.whenConnected(authority, CancellationToken.None);
		await context.succeed();
		const didConnect = await connected;

		context.setStatus(RemoteAgentHostConnectionStatus.disconnected);

		assert.deepStrictEqual({
			didConnect,
			authorityRegistrations: context.authorityRegistrations,
			disposedAuthorityRegistrations: context.disposedAuthorityRegistrations,
		}, {
			didConnect: true,
			authorityRegistrations: [{ authority, connected: false }],
			disposedAuthorityRegistrations: [authority],
		});
	});

	const blockedCases: [MissionControlConnectBlockedReason, string, string?][] = [
		['signedOut', '[Sign In] Sign in to GitHub', 'signIn'],
		['disabled', '[Open Settings] Turn on GitHub Environments', 'openSettings @id:chat.agentHost.githubEnvironments.enabled,chat.remoteAgentHostsEnabled,chat.disableAIFeatures'],
		['policyDisabled', '[] Your organization has turned off GitHub Environments'],
		['requireSSOUnsatisfied', '[] GitHub Environments requires an account in an organization approved by your administrator'],
		['notFound', '[] The signed-in GitHub account has no GitHub Environment'],
	];
	for (const [reason, explanation, action] of blockedCases) {
		test(`explains why it could not connect: ${reason}`, async () => {
			const context = fixture({ hosts: [host('offline')] });
			await context.fail(new MissionControlConnectBlockedError(reason));
			context.prompts.at(-1)?.choices[0]?.run();
			const [release, prompt, invoked] = context.log.slice(start.length);
			assert.deepStrictEqual({
				connected: await context.service.whenConnected(authority, CancellationToken.None),
				release,
				explained: prompt.startsWith(`prompt Warning remoteAgentHost.githubEnvironment.connectError ${explanation}`) && prompt.includes('Harbor environment'),
				invoked,
			}, { connected: false, release: 'release', explained: true, invoked: action });
		});
	}

	test('offers Retry after a failure and refreshes the explorer and folder settings once connected', async () => {
		const context = fixture({ hosts: [host('offline')] });
		await context.fail(new Error('relay unreachable'));
		context.prompts.at(-1)!.choices[0].run();
		await context.succeed();
		assert.deepStrictEqual(context.log.slice(2), [
			'release',
			`prompt Error remoteAgentHost.githubEnvironment.connectError [Retry] Couldn't connect to the GitHub Environment 'Harbor environment' that this window's folder is on: relay unreachable`,
			...reconnect,
		]);
	});

	test('refreshes a folder added after startup once its environment connects', async () => {
		const context = fixture({ folders: [] });
		context.setFolders([folderUri('/C:/Users/me/repo')]);
		await context.succeed();

		assert.deepStrictEqual(context.log, [...start, cacheLabel, ...refresh]);
	});

	test('connects again by itself once after a temporary service failure only', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const busy = () => new CloudSandboxRequestError(503, 'Mission Control connect failed: HTTP 503 code=environment_connection_unavailable', undefined, { code: 'environment_connection_unavailable' });
		const transient = fixture({ hosts: [host('online')] });
		await transient.fail(busy());
		await timeout(MAX_TRANSIENT_DELAY_MS);
		await transient.fail(busy());
		const unreachable = fixture({ hosts: [host('online')] });
		await unreachable.fail(new CloudSandboxRequestError(503, 'unreachable', undefined, { code: 'environment_unreachable' }));
		assert.deepStrictEqual({ transient: transient.log, unreachable: unreachable.log.slice(2, 4) }, {
			transient: [
				...start,
				`reserve ${authority} 90000`,
				'release',
				`connect ${environmentId}`,
				'release',
				`prompt Error remoteAgentHost.githubEnvironment.connectError [Retry] Couldn't connect to the GitHub Environment 'Harbor environment' that this window's folder is on: Mission Control connect failed: HTTP 503 code=environment_connection_unavailable`,
			],
			unreachable: [
				'release',
				`prompt Error remoteAgentHost.githubEnvironment.connectError [Retry] Couldn't connect to the GitHub Environment 'Harbor environment' that this window's folder is on: unreachable`,
			],
		});
	}));

	test('retries a transient Mission Control failure before admitting an existing connection', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const context = fixture({ hosts: [host('online')] });
		context.connections = [{ address, name: 'Harbor environment', status: RemoteAgentHostConnectionStatus.connected, pathStyle: PathStyle.Windows }];
		const connected = context.service.whenConnected(authority, CancellationToken.None);
		await context.fail(new CloudSandboxRequestError(503, 'Mission Control connect failed: HTTP 503 code=environment_connection_unavailable', undefined, { code: 'environment_connection_unavailable' }));
		await timeout(MAX_TRANSIENT_DELAY_MS);
		await context.succeed();

		assert.deepStrictEqual({
			connected: await connected,
			attempts: context.log.filter(entry => entry.startsWith('connect')),
		}, {
			connected: true,
			attempts: [`connect ${environmentId}`, `connect ${environmentId}`],
		});
	}));

	test('retries when the environment comes online after a failed attempt only', async () => {
		const context = fixture({ hosts: [host('offline')] });
		// Coming online during an attempt does not start another one.
		context.hosts.set([host('online')], undefined);
		context.hosts.set([host('offline')], undefined);
		await context.fail(new Error('offline'));
		context.hosts.set([host('online')], undefined);
		await context.succeed();
		context.hosts.set([host('offline')], undefined);
		context.hosts.set([host('online')], undefined);
		assert.deepStrictEqual(context.log.filter(entry => entry.startsWith('connect')), [
			`connect ${environmentId}`,
			`connect ${environmentId}`,
		]);
	});

	test('opens again, without focusing them, the editors on the environment that could not open before it connected', async () => {
		const context = fixture({ hosts: [host('offline')] });
		const errorEditorId = ErrorPlaceholderEditor.DESCRIPTOR.typeId;
		context.editors.push(
			context.editorPane(folderUri('/C:/Users/me/repo/failed.txt'), errorEditorId),
			context.editorPane(folderUri('/C:/Users/me/repo/open.txt'), 'workbench.editors.files.textFileEditor'),
			context.editorPane(folderUri('/home/me/tunnel.txt', agentHostAuthority('tunnel:abc')), errorEditorId),
			context.editorPane(URI.file('/local/file.txt'), errorEditorId),
		);
		await context.fail(new Error('offline'));
		const afterFailure = context.log.filter(entry => entry.startsWith('reopen'));
		context.hosts.set([host('online')], undefined);
		await context.succeed();
		assert.deepStrictEqual({ afterFailure, afterConnect: context.log.filter(entry => entry.startsWith('reopen')) }, {
			afterFailure: [],
			afterConnect: [`reopen ${folderUri('/C:/Users/me/repo/failed.txt')} {"pinned":true,"preserveFocus":true,"activation":${EditorActivation.PRESERVE}}`],
		});
	});

	test('asks before reconnecting after the connection is lost', async () => {
		const context = fixture();
		await context.succeed();
		context.log.length = 0;
		context.setStatus(RemoteAgentHostConnectionStatus.reconnecting);
		const whileReconnecting = [...context.log];
		context.setStatus(RemoteAgentHostConnectionStatus.disconnected);
		const lost = [...context.log];
		context.prompts.at(-1)!.choices[0].run();
		await context.succeed();
		assert.deepStrictEqual({ whileReconnecting, lost, reconnect: context.log.slice(lost.length) }, {
			whileReconnecting: [],
			lost: ['release', `prompt Warning remoteAgentHost.githubEnvironment.connectionLost [Reconnect] Lost the connection to the GitHub Environment 'Harbor environment' that this window's folder is on.`],
			reconnect,
		});
	});

	test('waits for an explicit reconnect after the user disconnects', async () => {
		const context = fixture({ hosts: [host('online')] });
		await context.succeed();
		context.setStatus(RemoteAgentHostConnectionStatus.disconnected);
		context.hosts.set([host('offline')], undefined);
		context.hosts.set([host('online')], undefined);
		const attemptsBeforeRetry = context.log.filter(entry => entry.startsWith('connect'));

		context.prompts.at(-1)!.choices[0].run();
		await context.succeed();

		assert.deepStrictEqual({
			attemptsBeforeRetry,
			allAttempts: context.log.filter(entry => entry.startsWith('connect')),
			connected: context.service.isConnected(authority),
		}, {
			attemptsBeforeRetry: [`connect ${environmentId}`],
			allAttempts: [`connect ${environmentId}`, `connect ${environmentId}`],
			connected: true,
		});
	});

	test('names the reason instead of offering Reconnect when GitHub Environments are turned off while connected', async () => {
		const context = fixture();
		await context.succeed();
		context.log.length = 0;
		context.enabled = false;
		context.setStatus(RemoteAgentHostConnectionStatus.disconnected);
		// Connecting fails at once while GitHub Environments are turned off.
		await context.fail(new MissionControlConnectBlockedError('policyDisabled'));
		assert.deepStrictEqual(context.log, [
			`reserve ${authority} 90000`,
			'release',
			`connect ${environmentId}`,
			'release',
			`prompt Warning remoteAgentHost.githubEnvironment.connectError [] Your organization has turned off GitHub Environments, so this window can't open the files of its folder on 'Harbor environment'.`,
		]);
	});

	test('connect starts another attempt only after a failed one, for a request that needs the environment', async () => {
		const context = fixture();
		const whileConnecting = context.service.connect(authority, CancellationToken.None);
		await context.fail(new Error('relay unreachable'));
		const failed = await whileConnecting;
		context.log.length = 0;
		const afterFailure = context.service.connect(authority, CancellationToken.None);
		await context.succeed();
		const connected = await afterFailure;
		const reconnectLog = [...context.log];
		assert.deepStrictEqual({
			failed,
			connected,
			reconnectLog,
			whileConnected: await context.service.connect(authority, CancellationToken.None),
			otherEnvironment: await context.service.connect(agentHostAuthority(cloudSandboxAddress('other')), CancellationToken.None),
			logAfterConnected: context.log.slice(reconnectLog.length),
		}, {
			failed: false,
			connected: true,
			reconnectLog: reconnect,
			whileConnected: true,
			otherEnvironment: false,
			logAfterConnected: [],
		});
	});

	test('does not admit an existing connection when Mission Control discovery fails', async () => {
		for (const error of [new Error('relay unreachable'), new MissionControlConnectBlockedError('notFound')]) {
			const context = fixture();
			context.connections = [{ address, name: 'Managed', status: RemoteAgentHostConnectionStatus.connected }];
			await context.fail(error);
			assert.deepStrictEqual({
				connected: await context.service.whenConnected(authority, CancellationToken.None),
				registered: context.authorityRegistrations,
				released: context.log.includes('release'),
			}, { connected: false, registered: [], released: true });
		}
	});

	test('adopts a connection that another part of the window makes after a failed attempt once Mission Control admits the window, and not after it turned the window down', async () => {
		const failed = fixture();
		await failed.fail(new Error('relay unreachable'));
		const denied = fixture();
		await denied.fail(new MissionControlConnectBlockedError('policyDisabled'));
		for (const context of [failed, denied]) {
			context.log.length = 0;
			context.connections = [{ address, name: 'Harbor environment', status: RemoteAgentHostConnectionStatus.connected, pathStyle: PathStyle.Windows }];
			context.setStatus(RemoteAgentHostConnectionStatus.connected);
		}
		const connected = failed.service.whenConnected(authority, CancellationToken.None);
		await failed.succeed();
		assert.deepStrictEqual({
			failed: { connected: await connected, log: failed.log },
			denied: { connected: await denied.service.whenConnected(authority, CancellationToken.None), log: denied.log },
		}, {
			failed: { connected: true, log: reconnect },
			denied: { connected: false, log: [] },
		});
	});

	test('stays silent when the attempt is cancelled', async () => {
		const context = fixture();
		await context.fail(new CancellationError());
		const connected = await context.service.connect(authority, CancellationToken.Cancelled);
		assert.deepStrictEqual({ connected, log: context.log }, { connected: false, log: [...start, 'release'] });
	});

	test('whenConnected answers false for other authorities and cancelled waits', async () => {
		const context = fixture();
		const cancellation = store.add(new CancellationTokenSource());
		const cancelled = context.service.whenConnected(authority, cancellation.token);
		const connected = context.service.whenConnected(authority, CancellationToken.None);
		cancellation.cancel();
		await context.succeed();
		assert.deepStrictEqual({
			cancelled: await cancelled,
			connected: await connected,
			otherEnvironment: await context.service.whenConnected(agentHostAuthority(cloudSandboxAddress('other')), CancellationToken.None),
			tunnel: await context.service.whenConnected(agentHostAuthority('tunnel:abc'), CancellationToken.None),
		}, { cancelled: false, connected: true, otherEnvironment: false, tunnel: false });
	});

	test('cancels the attempt when the folder leaves the workspace', async () => {
		const context = fixture();
		const connected = context.service.whenConnected(authority, CancellationToken.None);
		context.setFolders([]);
		assert.deepStrictEqual({
			log: context.log,
			attemptCancelled: context.connects[0].token.isCancellationRequested,
			connected: await connected,
		}, {
			log: [...start, 'release'],
			attemptCancelled: true,
			connected: false,
		});
	});

	for (const result of ['success', 'failure']) {
		test(`holds only this environment's chat activation until connection ${result}, then defers to other activators`, async () => {
			const sessionType = remoteAgentHostSessionTypeId(authority, 'copilotcli');
			const registry = Registry.as<IAsyncChatSessionActivationRegistry>(ChatSessionsExtensions.AsyncActivation);
			store.add(registry.register({ priority: 1, matchSessionType: type => type === sessionType, waitForActivation: async () => false }));
			const previous = registry.getActivators(sessionType);
			const context = fixture();
			const [activator, ...others] = registry.getActivators(sessionType);
			let settled = false;
			const activated = context.instantiation.invokeFunction(accessor => activator.waitForActivation(accessor, sessionType)).finally(() => settled = true);
			await timeout(0);
			const settledBeforeConnect = settled;
			const unrelated = [
				remoteAgentHostSessionTypeId(agentHostAuthority(cloudSandboxAddress('other-environment')), 'copilotcli'),
				remoteAgentHostSessionTypeId(agentHostAuthority('tunnel:abc'), 'copilotcli'),
				'agent-host-copilotcli',
			].filter(type => registry.getActivators(type).includes(activator));
			if (result === 'success') {
				await context.succeed();
			} else {
				await context.fail(new Error('relay unreachable'));
			}
			const handled = await activated;
			context.setFolders([]);
			assert.deepStrictEqual({ others, unrelated, settledBeforeConnect, handled, remaining: registry.getActivators(sessionType) },
				{ others: previous, unrelated: [], settledBeforeConnect: false, handled: false, remaining: previous });
		});
	}

	function fixture(options: {
		folders?: URI[];
		configuration?: URI;
		reload?: DeferredPromise<void>;
		hosts?: IMissionControlHost[];
		isSessionsWindow?: boolean;
		isWeb?: boolean;
		configuredEntries?: IRemoteAgentHostEntry[];
	} = {}) {
		const log: string[] = [];
		const authorityRegistrations: { authority: string; connected: boolean }[] = [];
		const disposedAuthorityRegistrations: string[] = [];
		const prompts: { severity: Severity; choices: IPromptChoice[] }[] = [];
		const connects: { token: CancellationToken; result: DeferredPromise<void> }[] = [];
		const hosts = observableValue<readonly IMissionControlHost[]>('hosts', options.hosts ?? []);
		const connectionsChanged = store.add(new Emitter<void>());
		const foldersChanged = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		let folders = (options.folders ?? [folderUri('/C:/Users/me/repo')]).map(toWorkspaceFolder);
		const instantiation = store.add(new TestInstantiationService());
		const context = {
			instantiation,
			log,
			prompts,
			connects,
			authorityRegistrations,
			disposedAuthorityRegistrations,
			hosts,
			enabled: true,
			connections: [] as IRemoteAgentHostConnectionInfo[],
			editors: [] as IVisibleEditorPane[],
			service: undefined! as GitHubEnvironmentWorkspaceService,
			editorPane(resource: URI, typeId: string): IVisibleEditorPane {
				return new class extends mock<IVisibleEditorPane>() {
					override readonly input = new class extends mock<EditorInput>() {
						override get typeId() { return typeId; }
						override get resource() { return resource; }
					};
					override readonly options = { pinned: true };
					override readonly group = new class extends mock<IEditorGroup>() {
						override async openEditor(editor: EditorInput, editorOptions?: IEditorOptions) {
							log.push(`reopen ${editor.resource} ${JSON.stringify(editorOptions)}`);
							return undefined;
						}
					};
					override getId() { return typeId; }
				};
			},
			async succeed(): Promise<void> {
				context.connections = [{ address, name: 'Harbor environment', status: RemoteAgentHostConnectionStatus.connected, pathStyle: PathStyle.Windows }];
				connects.at(-1)!.result.complete();
				await timeout(0);
			},
			async fail(error: unknown): Promise<void> {
				connects.at(-1)!.result.error(error);
				await timeout(0);
			},
			setStatus(status: RemoteAgentHostConnectionStatus): void {
				context.connections = context.connections.map(connection => ({ ...connection, status }));
				connectionsChanged.fire();
			},
			setFolders(uris: URI[]): void {
				folders = uris.map(toWorkspaceFolder);
				foldersChanged.fire({ added: [], removed: [], changed: [] });
			},
		};

		instantiation.stub(IWorkbenchEnvironmentService, { isSessionsWindow: !!options.isSessionsWindow });
		instantiation.stub(IWorkspaceContextService, {
			onDidChangeWorkspaceFolders: foldersChanged.event,
			getWorkspace: () => ({ id: 'test', uri: undefined, folders, configuration: options.configuration }),
		});
		instantiation.stub(IAgentHostFileSystemService, {
			registerAuthority(registeredAuthority) {
				context.authorityRegistrations.push({ authority: registeredAuthority, connected: context.service.isConnected(authority) });
				return toDisposable(() => context.disposedAuthorityRegistrations.push(registeredAuthority));
			},
			reserveAuthority(reserved, timeoutMs) {
				log.push(`reserve ${reserved} ${timeoutMs}`);
				return toDisposable(() => log.push('release'));
			}
		});
		instantiation.stub(IMissionControlEnvironmentService, {
			hosts,
			get enabled() { return context.enabled; },
			connect(id, token) {
				log.push(`connect ${id}`);
				const result = new DeferredPromise<void>();
				connects.push({ token, result });
				return result.p;
			}
		});
		const peer = new class extends mock<IAgentConnection>() { };
		instantiation.stub(IRemoteAgentHostService, {
			onDidChangeConnections: connectionsChanged.event,
			onDidChangeConfiguredEntries: Event.None,
			configuredEntries: options.configuredEntries ?? [],
			get connections() { return context.connections; },
			getDisplayNameOverride: () => undefined,
			getConnection: connectionAddress => context.connections.some(connection => connection.address === connectionAddress && RemoteAgentHostConnectionStatus.isConnected(connection.status)) ? peer : undefined,
		});
		instantiation.stub(INotificationService, {
			prompt(severity, message, choices, promptOptions) {
				prompts.push({ severity, choices });
				log.push(`prompt ${Severity[severity]} ${promptOptions?.telemetry} [${choices.map(choice => choice.label).join(', ')}] ${message}`);
				return new class extends mock<INotificationHandle>() {
					override close() {
						log.push('closeNotification');
					}
				};
			}
		});
		instantiation.stub(IDefaultAccountService, { signIn: async () => { log.push('signIn'); return null; } });
		instantiation.stub(IPreferencesService, { openSettings: async settings => { log.push(`openSettings ${settings?.query}`); return undefined; } });
		instantiation.stub(ICommandService, { executeCommand: async id => { log.push(`command ${id}`); return undefined; } });
		const hostLabels = new Map<string, string>();
		instantiation.stub(ILabelService, {
			getHostLabel: (_scheme, hostAuthority) => hostLabels.get(hostAuthority ?? '') ?? '',
			registerCachedFormatter(formatter) {
				log.push(`cacheLabel ${formatter.authority} ${formatter.formatting.workspaceSuffix} ${formatter.formatting.separator}`);
				hostLabels.set(formatter.authority!, formatter.formatting.workspaceSuffix!);
				return toDisposable(() => { });
			}
		});
		instantiation.stub(IEditorService, { get visibleEditorPanes() { return context.editors; } });
		instantiation.stub(IConfigurationService, {
			async reloadConfiguration(target) {
				log.push(`reloadConfiguration ${typeof target === 'object' ? target.uri.toString() : target}`);
				await options.reload?.p;
			}
		});
		instantiation.stub(ILogService, new NullLogService());
		context.service = store.add(instantiation.createInstance(GitHubEnvironmentWorkspaceService, !!options.isWeb));
		return context;
	}
});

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
import { ILabelService, ResourceLabelFormatter } from '../../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationHandle, INotificationService, IPromptChoice, IPromptOptions, NotificationMessage, Severity } from '../../../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFolder, IWorkspaceFoldersChangeEvent, toWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { ErrorPlaceholderEditor } from '../../../../../browser/parts/editor/editorPlaceholder.js';
import { IVisibleEditorPane } from '../../../../../common/editor.js';
import { EditorInput } from '../../../../../common/editor/editorInput.js';
import { IAgentHostFileSystemService } from '../../../../../services/agentHost/common/agentHostFileSystemService.js';
import { IEditorGroup } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IPreferencesService, ISettingsEditorOptions } from '../../../../../services/preferences/common/preferences.js';
import { getGitHubEnvironmentWorkspaceFolders, GitHubEnvironmentWorkspaceService } from '../../../browser/remoteAgentHost/gitHubEnvironmentWorkspaceConnector.js';
import { ChatSessionsExtensions, IAsyncChatSessionActivationContribution, IAsyncChatSessionActivationRegistry } from '../../../common/chatSessionsService.js';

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

/** The chat session activators that `create` registers, by the session types they activate. */
function withAddedActivators<T, K extends string>(create: () => T, sessionTypes: Record<K, string>): { context: T; added: Record<K, IAsyncChatSessionActivationContribution[]>; registry: IAsyncChatSessionActivationRegistry } {
	const registry = Registry.as<IAsyncChatSessionActivationRegistry>(ChatSessionsExtensions.AsyncActivation);
	const before = new Set(Object.values<string>(sessionTypes).flatMap(sessionType => registry.getActivators(sessionType)));
	const context = create();
	const added = Object.fromEntries(Object.entries<string>(sessionTypes).map(([kind, sessionType]) =>
		[kind, registry.getActivators(sessionType).filter(activator => !before.has(activator))])) as Record<K, IAsyncChatSessionActivationContribution[]>;
	return { context, added, registry };
}

suite('GitHubEnvironmentWorkspaceService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('does not treat a managed cloud sandbox workspace as a GitHub Environment', () => {
		const workspaceContextService = new class extends mock<IWorkspaceContextService>() {
			override getWorkspace(): IWorkspace {
				return {
					id: 'test',
					uri: undefined,
					folders: [toWorkspaceFolder(folderUri('/workspace'))],
				};
			}
		};
		const configuredEntries: IRemoteAgentHostEntry[] = [{
			name: 'Managed sandbox',
			connection: {
				type: RemoteAgentHostEntryType.CloudSandbox,
				environmentId,
				address,
			},
		}];

		assert.deepStrictEqual([...getGitHubEnvironmentWorkspaceFolders(workspaceContextService, configuredEntries)], []);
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
		assert.deepStrictEqual({ log: context.log, connected: await connected }, {
			log: [
				`reserve ${authority} 90000`,
				`connect ${environmentId}`,
				`cacheLabel ${authority} Harbor environment \\`,
			],
			connected: true,
		});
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

	test('explains why it could not connect, with the action that fixes it', async () => {
		const reasons: MissionControlConnectBlockedReason[] = ['signedOut', 'disabled', 'policyDisabled', 'requireSSOUnsatisfied', 'notFound'];
		const results: Record<string, unknown> = {};
		for (const reason of reasons) {
			const context = fixture({ hosts: [host('offline')] });
			const connected = context.service.whenConnected(authority, CancellationToken.None);
			await context.fail(new MissionControlConnectBlockedError(reason));
			context.prompts.at(-1)?.choices[0]?.run();
			results[reason] = { log: context.log.slice(2), connected: await connected };
		}
		assert.deepStrictEqual(results, {
			signedOut: {
				log: ['release', `prompt Warning remoteAgentHost.githubEnvironment.connectError [Sign In] Sign in to GitHub to open the files of this window's folder on the GitHub Environment 'Harbor environment'.`, 'signIn'],
				connected: false,
			},
			disabled: {
				log: ['release', `prompt Warning remoteAgentHost.githubEnvironment.connectError [Open Settings] Turn on GitHub Environments to open the files of this window's folder on 'Harbor environment'.`, 'openSettings @id:chat.agentHost.githubEnvironments.enabled,chat.remoteAgentHostsEnabled,chat.disableAIFeatures'],
				connected: false,
			},
			policyDisabled: {
				log: ['release', `prompt Warning remoteAgentHost.githubEnvironment.connectError [] Your organization has turned off GitHub Environments, so this window can't open the files of its folder on 'Harbor environment'.`],
				connected: false,
			},
			requireSSOUnsatisfied: {
				log: ['release', `prompt Warning remoteAgentHost.githubEnvironment.connectError [] GitHub Environments requires an account in an organization approved by your administrator, so this window can't open the files of its folder on 'Harbor environment'.`],
				connected: false,
			},
			notFound: {
				log: ['release', `prompt Warning remoteAgentHost.githubEnvironment.connectError [] The signed-in GitHub account has no GitHub Environment 'Harbor environment', so this window can't open the files of its folder.`],
				connected: false,
			},
		});
	});

	test('offers Retry after a failure and refreshes the explorer and folder settings once connected', async () => {
		const context = fixture({ hosts: [host('offline')] });
		await context.fail(new Error('relay unreachable'));
		context.prompts.at(-1)!.choices[0].run();
		await context.succeed();
		assert.deepStrictEqual(context.log.slice(2), [
			'release',
			`prompt Error remoteAgentHost.githubEnvironment.connectError [Retry] Couldn't connect to the GitHub Environment 'Harbor environment' that this window's folder is on: relay unreachable`,
			'closeNotification',
			`reserve ${authority} 90000`,
			`connect ${environmentId}`,
			`cacheLabel ${authority} Harbor environment \\`,
			'command workbench.files.action.refreshFilesExplorer',
			`reloadConfiguration ${folderUri('/C:/Users/me/repo')}`,
		]);
	});

	test('refreshes a folder added after startup once its environment connects', async () => {
		const context = fixture({ folders: [] });
		context.setFolders([folderUri('/C:/Users/me/repo')]);
		await context.succeed();

		assert.deepStrictEqual(context.log, [
			`reserve ${authority} 90000`,
			`connect ${environmentId}`,
			`cacheLabel ${authority} Harbor environment \\`,
			'command workbench.files.action.refreshFilesExplorer',
			`reloadConfiguration ${folderUri('/C:/Users/me/repo')}`,
		]);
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
				`reserve ${authority} 90000`,
				`connect ${environmentId}`,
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
			// Reads fail instead of waiting for a connection that is not coming.
			lost: ['release', `prompt Warning remoteAgentHost.githubEnvironment.connectionLost [Reconnect] Lost the connection to the GitHub Environment 'Harbor environment' that this window's folder is on.`],
			reconnect: [
				'closeNotification',
				`reserve ${authority} 90000`,
				`connect ${environmentId}`,
				`cacheLabel ${authority} Harbor environment \\`,
				'command workbench.files.action.refreshFilesExplorer',
				`reloadConfiguration ${folderUri('/C:/Users/me/repo')}`,
			],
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
			reconnectLog: [
				'closeNotification',
				`reserve ${authority} 90000`,
				`connect ${environmentId}`,
				`cacheLabel ${authority} Harbor environment \\`,
				'command workbench.files.action.refreshFilesExplorer',
				`reloadConfiguration ${folderUri('/C:/Users/me/repo')}`,
			],
			whileConnected: true,
			otherEnvironment: false,
			logAfterConnected: [],
		});
	});

	test('does not admit an existing connection when Mission Control discovery fails', async () => {
		const peer = { address, name: 'Managed', status: RemoteAgentHostConnectionStatus.connected };
		const failed = fixture();
		failed.connections = [peer];
		await failed.fail(new Error('relay unreachable'));
		const denied = fixture({ hosts: [host('offline')] });
		denied.connections = [peer];
		await denied.fail(new MissionControlConnectBlockedError('notFound'));
		assert.deepStrictEqual({
			failed: { connected: await failed.service.whenConnected(authority, CancellationToken.None), log: failed.log },
			denied: { connected: await denied.service.whenConnected(authority, CancellationToken.None), log: denied.log },
		}, {
			failed: {
				connected: false,
				log: [
					`reserve ${authority} 90000`,
					`connect ${environmentId}`,
					'release',
					`prompt Error remoteAgentHost.githubEnvironment.connectError [Retry] Couldn't connect to the GitHub Environment 'GitHub Environment' that this window's folder is on: relay unreachable`,
				],
			},
			denied: {
				connected: false,
				log: [
					`reserve ${authority} 90000`,
					`connect ${environmentId}`,
					'release',
					`prompt Warning remoteAgentHost.githubEnvironment.connectError [] The signed-in GitHub account has no GitHub Environment 'Harbor environment', so this window can't open the files of its folder.`,
				],
			},
		});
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
			failed: {
				connected: true,
				log: [
					'closeNotification',
					`reserve ${authority} 90000`,
					`connect ${environmentId}`,
					`cacheLabel ${authority} Harbor environment \\`,
					'command workbench.files.action.refreshFilesExplorer',
					`reloadConfiguration ${folderUri('/C:/Users/me/repo')}`,
				],
			},
			denied: { connected: false, log: [] },
		});
	});

	test('stays silent when the attempt is cancelled', async () => {
		const context = fixture();
		await context.fail(new CancellationError());
		assert.deepStrictEqual(context.log.slice(2), ['release']);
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
			log: [`reserve ${authority} 90000`, `connect ${environmentId}`, 'release'],
			attemptCancelled: true,
			connected: false,
		});
	});

	test('holds chat activation for the window\'s environment until its connection attempt ends, then defers to the connection\'s activators', async () => {
		const sessionType = remoteAgentHostSessionTypeId(authority, 'copilotcli');
		const asyncActivation = Registry.as<IAsyncChatSessionActivationRegistry>(ChatSessionsExtensions.AsyncActivation);
		// Stand-ins for the connection's activators: the cloud sandbox history (priority 1) and the generic remote one.
		for (const priority of [1, undefined]) {
			store.add(asyncActivation.register({ priority, matchSessionType: type => type === sessionType, waitForActivation: async () => false }));
		}
		const { context, added, registry } = withAddedActivators(() => fixture(), {
			environment: sessionType,
			otherEnvironment: remoteAgentHostSessionTypeId(agentHostAuthority(cloudSandboxAddress('other-environment')), 'copilotcli'),
			tunnel: remoteAgentHostSessionTypeId(agentHostAuthority('tunnel:abc'), 'copilotcli'),
			local: 'agent-host-copilotcli',
		});
		const [activator] = added.environment;
		let settled = false;
		const activated = context.instantiation.invokeFunction(accessor => activator.waitForActivation(accessor, sessionType)).finally(() => settled = true);
		await timeout(0);
		const settledBeforeConnect = settled;
		await context.succeed();
		assert.deepStrictEqual({
			matches: Object.fromEntries(Object.entries(added).map(([kind, activators]) => [kind, activators.length])),
			consultedFirst: registry.getActivators(sessionType)[0] === activator,
			settledBeforeConnect,
			activated: await activated,
		}, {
			matches: { environment: 1, otherEnvironment: 0, tunnel: 0, local: 0 },
			consultedFirst: true,
			settledBeforeConnect: false,
			activated: false,
		});
	});

	test('a failed connection attempt releases chat activation, and none is held without the folder', async () => {
		const sessionType = remoteAgentHostSessionTypeId(authority, 'copilotcli');
		const { context, added, registry } = withAddedActivators(() => fixture(), { environment: sessionType });
		const [activator] = added.environment;
		const activated = context.instantiation.invokeFunction(accessor => activator.waitForActivation(accessor, sessionType));
		await context.fail(new Error('relay unreachable'));
		const activatedAfterFailure = await activated;
		context.setFolders([]);
		assert.deepStrictEqual({
			activatedAfterFailure,
			matchesWithoutFolder: registry.getActivators(sessionType).includes(activator),
		}, {
			activatedAfterFailure: false,
			matchesWithoutFolder: false,
		});
	});

	function fixture(options: { folders?: URI[]; hosts?: IMissionControlHost[] } = {}) {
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

		instantiation.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
			override readonly onDidChangeWorkspaceFolders = foldersChanged.event;
			override getWorkspace(): IWorkspace {
				return { id: 'test', uri: undefined, folders };
			}
		});
		instantiation.stub(IAgentHostFileSystemService, new class extends mock<IAgentHostFileSystemService>() {
			override registerAuthority(registeredAuthority: string) {
				context.authorityRegistrations.push({ authority: registeredAuthority, connected: context.service.isConnected(authority) });
				return toDisposable(() => context.disposedAuthorityRegistrations.push(registeredAuthority));
			}
			override reserveAuthority(reserved: string, timeoutMs: number) {
				log.push(`reserve ${reserved} ${timeoutMs}`);
				return toDisposable(() => log.push('release'));
			}
		});
		instantiation.stub(IMissionControlEnvironmentService, new class extends mock<IMissionControlEnvironmentService>() {
			override readonly hosts = hosts;
			override get enabled() { return context.enabled; }
			override connect(id: string, token: CancellationToken): Promise<void> {
				log.push(`connect ${id}`);
				const result = new DeferredPromise<void>();
				connects.push({ token, result });
				return result.p;
			}
		});
		instantiation.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConnections = connectionsChanged.event;
			override readonly onDidChangeConfiguredEntries = Event.None;
			override get configuredEntries() { return []; }
			override get connections() { return context.connections; }
			override getDisplayNameOverride() { return undefined; }
			override getConnection(connectionAddress: string) {
				return connectionAddress === address && context.connections.some(connection => connection.address === address && RemoteAgentHostConnectionStatus.isConnected(connection.status)) ? new class extends mock<IAgentConnection>() {
				} : undefined;
			}
		});
		instantiation.stub(INotificationService, new class extends mock<INotificationService>() {
			override prompt(severity: Severity, message: NotificationMessage, choices: IPromptChoice[], promptOptions?: IPromptOptions): INotificationHandle {
				prompts.push({ severity, choices });
				log.push(`prompt ${Severity[severity]} ${promptOptions?.telemetry} [${choices.map(choice => choice.label).join(', ')}] ${message}`);
				return new class extends mock<INotificationHandle>() {
					override close() {
						log.push('closeNotification');
					}
				};
			}
		});
		instantiation.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			override async signIn() {
				log.push('signIn');
				return null;
			}
		});
		instantiation.stub(IPreferencesService, new class extends mock<IPreferencesService>() {
			override async openSettings(settingsOptions: ISettingsEditorOptions) {
				log.push(`openSettings ${settingsOptions.query}`);
				return undefined;
			}
		});
		instantiation.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<R>(id: string): Promise<R | undefined> {
				log.push(`command ${id}`);
				return undefined;
			}
		});
		// Stands in for the formatter that a registered connection contributes.
		const hostLabels = new Map<string, string>();
		instantiation.stub(ILabelService, new class extends mock<ILabelService>() {
			override getHostLabel(_scheme: string, hostAuthority?: string) {
				return hostLabels.get(hostAuthority ?? '') ?? '';
			}
			override registerCachedFormatter(formatter: ResourceLabelFormatter) {
				log.push(`cacheLabel ${formatter.authority} ${formatter.formatting.workspaceSuffix} ${formatter.formatting.separator}`);
				hostLabels.set(formatter.authority!, formatter.formatting.workspaceSuffix!);
				return toDisposable(() => { });
			}
		});
		instantiation.stub(IEditorService, new class extends mock<IEditorService>() {
			override get visibleEditorPanes() { return context.editors; }
		});
		instantiation.stub(IConfigurationService, new class extends mock<IConfigurationService>() {
			override async reloadConfiguration(target?: ConfigurationTarget | IWorkspaceFolder) {
				log.push(`reloadConfiguration ${typeof target === 'object' ? target.uri.toString() : target}`);
			}
		});
		instantiation.stub(ILogService, new NullLogService());
		context.service = store.add(instantiation.createInstance(GitHubEnvironmentWorkspaceService));
		return context;
	}
});

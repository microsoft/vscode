/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable } from '../../../../base/common/observable.js';
import type { IAgentHostClientCertificatesProvider } from '../../../../platform/agentHost/common/clientCertificatesProtocol.js';
import type { IAgentHostClientProxyProvider } from '../../../../platform/agentHost/common/clientProxyProtocol.js';
import type { IAgentHostClientForwardingProvider } from '../../../../platform/agentHost/common/clientForwardingProtocol.js';
import { URI } from '../../../../base/common/uri.js';
import { IProtocolTransport } from '../../../../platform/agentHost/common/state/sessionTransport.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { findDevContainerSample, IDevContainerRepository } from '../../../../platform/agentHost/common/devContainerSamples.js';
import { DevContainerEngine, getDevContainerEngines, IDevContainerAgentHostMainService, IDevContainerHostFolderContainer } from '../../../../platform/agentHost/common/devContainerAgentHost.js';
import { RemoteAgentHostsEnabledSettingId } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';

export function getDevContainerConfigurationUris(workspaceUri: URI): URI[] {
	return [
		URI.joinPath(workspaceUri, '.devcontainer', 'devcontainer.json'),
		URI.joinPath(workspaceUri, '.devcontainer.json'),
	];
}

/** Experimental setting that enables Dev Container Agent Host sessions. */
export const DevContainerAgentHostEnabledSettingId = 'chat.agentHost.devContainer.enabled';

export const DevContainerSamplesEnabledSettingId = 'chat.agentHost.devContainer.samples.enabled';

export const DevContainerIdleTimeoutSettingId = 'chat.agentHost.devContainer.idleTimeout';

/** Why the Agents window stops or removes a Dev Container. */
export type DevContainerStopReason =
	/** No session was active for the idle timeout ({@link DevContainerIdleTimeoutSettingId}). */
	| 'idle'
	/** The last unarchived session was archived. */
	| 'archive'
	/** Unarchiving the only session failed, so the container is stopped again. */
	| 'unarchiveFailed'
	/** All unarchived sessions were deleted. */
	| 'delete';

/** Hidden experimental setting that enables combining Dev Container execution with a new worktree. */
export const DevContainerWorktreeEnabledSettingId = 'chat.agentHost.devContainer.worktree.enabled';

/** Experimental setting that keeps user and agent state of new Dev Containers on a volume across rebuilds. */
export const DevContainerStateVolumeEnabledSettingId = 'chat.agentHost.devContainer.stateVolume.enabled';

/** Experimental setting that enables Dev Container environments created from a base image on this computer and on SSH, Tunnel, and WSL hosts. */
export const DevContainerEnvironmentsEnabledSettingId = 'chat.agentHost.devContainer.environments.enabled';

/** Experimental setting that forwards the client's Git configuration, Git credentials, and SSH and GPG agents into Dev Containers without sandboxing. */
export const DevContainerCredentialForwardingEnabledSettingId = 'chat.agentHost.devContainer.credentialForwarding.enabled';

/** Experimental setting that lets agents create Dev Container environments and continue work in them. */
export const DevContainerHandoffEnabledSettingId = 'chat.agentHost.devContainer.handoff.enabled';

/** Experimental setting that lists and connects the running Dev Containers of folders, such as those opened in editor windows. */
export const DevContainerDiscoveryEnabledSettingId = 'chat.agentHost.devContainer.discovery.enabled';

/** Experimental setting that selects the container engine of new Dev Containers: `docker`, `wslc` (WSL containers), `appleContainer` (Apple container), or `ask`. */
export const DevContainerEngineSettingId = 'chat.agentHost.devContainer.containerEngine';

/** Experiment-controlled setting that lets new Dev Containers use WSL containers (`wslc`), so they can be held back without a release. */
export const DevContainerWslcEnabledSettingId = 'chat.agentHost.devContainer.wslc.enabled';

/**
 * Whether new Dev Containers can use WSL containers. Read on the client rather than on hosts, so it also applies to
 * older hosts. Existing containers and environments keep their engine.
 */
export function isDevContainerWslcEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(DevContainerWslcEnabledSettingId) !== false;
}

/** Experiment-controlled setting that lets new Dev Containers use Apple's containerization (Apple's `container` CLI) on macOS, off by default. */
export const DevContainerAppleContainerEnabledSettingId = 'chat.agentHost.devContainer.appleContainer.enabled';

/**
 * Whether new Dev Containers can use Apple's container. Read on the client rather than on hosts, like
 * {@link isDevContainerWslcEnabled}. Existing containers and environments keep their engine.
 */
export function isDevContainerAppleContainerEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(DevContainerAppleContainerEnabledSettingId) === true;
}

/**
 * Whether new Dev Containers can use an engine: WSLc only while {@link isDevContainerWslcEnabled}, and Apple's container
 * only while {@link isDevContainerAppleContainerEnabled}.
 */
export function isNewDevContainerEngineEnabled(engine: DevContainerEngine, configurationService: IConfigurationService): boolean {
	switch (engine) {
		case 'wslc': return isDevContainerWslcEnabled(configurationService);
		case 'appleContainer': return isDevContainerAppleContainerEnabled(configurationService);
		default: return true;
	}
}

/** The engines of a host that new Dev Containers can use, see {@link isNewDevContainerEngineEnabled}. */
export function getNewDevContainerEngines(available: readonly DevContainerEngine[], configurationService: IConfigurationService): readonly DevContainerEngine[] {
	return available.filter(engine => isNewDevContainerEngineEnabled(engine, configurationService));
}

/** Whether a host has a container engine that new Dev Containers can use, see {@link getNewDevContainerEngines}. */
export async function isNewDevContainerEngineAvailable(service: IDevContainerAgentHostMainService, configurationService: IConfigurationService): Promise<boolean> {
	return getNewDevContainerEngines((await getDevContainerEngines(service)).available, configurationService).length > 0;
}

/** {@link IDevContainerEnvironment.sourceAddress} of Dev Container environments on this computer. No SSH, Tunnel, or WSL host address equals it. */
export const LocalDevContainerEnvironmentHost = 'local';

/** Whether Dev Container environments are available, apart from their experiment-controlled setting. */
export function canUseDevContainerEnvironments(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(DevContainerAgentHostEnabledSettingId) === true
		&& configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId) === true
		&& configurationService.getValue<boolean>('chat.disableAIFeatures') !== true;
}

/** Whether Dev Container environments can be created and are offered as remote environments. */
export function areDevContainerEnvironmentsEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(DevContainerEnvironmentsEnabledSettingId) === true && canUseDevContainerEnvironments(configurationService);
}

/** Whether agents can create Dev Container environments, which also requires the environments themselves to be enabled. */
export function isDevContainerHandoffEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(DevContainerHandoffEnabledSettingId) === true && areDevContainerEnvironmentsEnabled(configurationService);
}

/** Whether the running Dev Containers of folders on this computer and on connected hosts are listed and connected. */
export function isDevContainerDiscoveryEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(DevContainerDiscoveryEnabledSettingId) === true && canUseDevContainerEnvironments(configurationService);
}

/** Whether new sample workspaces can be selected, independently of already-created sessions. */
export function areDevContainerSamplesEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(DevContainerSamplesEnabledSettingId) === true
		&& configurationService.getValue<boolean>(DevContainerAgentHostEnabledSettingId) === true
		&& configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId) === true
		&& configurationService.getValue<boolean>('chat.disableAIFeatures') !== true;
}

/** Whether a session in `workspaceUri` that runs on a Dev Container can also use New Worktree isolation. */
export function isDevContainerWorktreeEnabled(workspaceUri: URI | undefined, configurationService: IConfigurationService): boolean {
	return !(workspaceUri && findDevContainerSample(workspaceUri)) && configurationService.getValue<boolean>(DevContainerWorktreeEnabledSettingId) === true;
}

/** Agent Host transport and workspace mapping produced by a Dev Container connector. */
export interface IDevContainerAgentHostConnection {
	/**
	 * Stable address that uniquely identifies this source workspace's running
	 * container while the connection is active.
	 */
	readonly address: string;
	readonly name: string;
	readonly transportFactory: () => IProtocolTransport;
	readonly transportDisposable?: IDisposable;
	readonly workspaceUri: URI;
	/** Native source path reported by the host that launched the container. */
	readonly hostWorkspaceFolder?: string;
	readonly repository?: IDevContainerRepository;
	/** The container engine that runs the container, which later connections to it request. */
	readonly engine: DevContainerEngine;
	/**
	 * Whether this computer's Docker engine has the volume of a Dev Container environment on a WSL host, so the Dev
	 * Containers extension, which cannot address the distribution for a volume, opens it there.
	 */
	readonly volumeOnLocalDockerEngine?: boolean;
	readonly sandboxSupported?: boolean;
	readonly defaultDirectory?: string;
	readonly clientCertificates?: IAgentHostClientCertificatesProvider;
	readonly clientProxy?: IAgentHostClientProxyProvider;
	/** Forwards the client's Git identity, and without sandboxing, its Git configuration, Git credentials and agents. */
	readonly clientForwarding?: IAgentHostClientForwardingProvider;
}

/** Options for {@link IDevContainerAgentHostConnector.createConnection}. */
export interface IDevContainerAgentHostConnectionOptions extends IDevContainerEngineOptions {
	readonly resume: boolean;
	readonly sandboxEnabled?: boolean;
	/** Names the connection of a Dev Container environment, which otherwise gets a name for its host. */
	readonly name?: string;
	/**
	 * Connects only while the folder's container is running, without starting or creating it, also when reconnecting
	 * without user action. Failing that check neither reveals the log nor counts as a failed connection.
	 */
	readonly requireRunning?: boolean;
	/**
	 * Whether the connection is made without user action, e.g., to a running folder container that discovery found, to an
	 * environment whose host connected, to rebuild a connection, or to restore one after stopping its container failed.
	 * Only telemetry reports it.
	 */
	readonly automatic?: boolean;
}

/** How the container engine of a new Dev Container is chosen. An existing container keeps its engine. */
export interface IDevContainerEngineOptions {
	/** The engine, e.g., one that the user asked an agent for, which must be available on the container's host. */
	readonly engine?: DevContainerEngine;
	/**
	 * Whether `ask` in {@link DevContainerEngineSettingId} may show a pick, true by default. Agents' containers prefer
	 * Docker instead, so a pick does not interrupt the user.
	 */
	readonly promptForEngine?: boolean;
}

/** Creates a Dev Container and connects to its Agent Host. */
export interface IDevContainerAgentHostConnector {
	readonly onDidChangeSandboxSupport?: Event<{ readonly workspaceUri: URI; readonly supported: boolean }>;
	/** Whether the workspace has a supported configuration and a container engine is available on its host. */
	isAvailable(workspaceUri: URI): Promise<boolean>;
	/** Whether this computer has a container engine for new Dev Containers, see {@link getNewDevContainerEngines}. */
	isLocalContainerEngineAvailable?(): Promise<boolean>;
	/** The folder Dev Containers on this computer's container engines, Docker, WSLc and Apple container, regardless of settings. */
	listLocalFolderContainers?(): Promise<readonly IDevContainerHostFolderContainer[]>;
	createConnection(workspaceUri: URI, address: string, token: CancellationToken, options?: IDevContainerAgentHostConnectionOptions): Promise<IDevContainerAgentHostConnection>;
	stopContainer?(workspaceUri: URI): Promise<boolean>;
	removeContainer?(workspaceUri: URI): Promise<boolean>;
	showLog(workspaceUri: URI): Promise<void>;
}

/** Sessions provider and workspace selected after connecting a Dev Container. */
export interface IDevContainerAgentHostTarget {
	readonly providerId: string;
	readonly workspaceUri: URI;
	/** Release this caller's ownership of the shared workspace connection. */
	release(): Promise<void>;
}

/**
 * A standalone Dev Container created from an image on this computer or on an SSH, Tunnel, or WSL host, offered as its own remote environment.
 * One on a remote host connects and disconnects with that host; one on this computer connects on first use.
 */
export interface IDevContainerEnvironment {
	/** Address of the container's Agent Host connection, which also identifies the environment. */
	readonly address: string;
	/** Address of the SSH, Tunnel, or WSL host that runs the container, or {@link LocalDevContainerEnvironmentHost}. */
	readonly sourceAddress: string;
	readonly providerId: string;
}

/** A Dev Container environment that was just created and connected. */
export interface ICreatedDevContainerEnvironment extends IDevContainerEnvironment {
	/** The container's workspace folder on its Agent Host connection, if the connection reported it. */
	readonly workspaceUri: URI | undefined;
	/** The container engine that runs the container, if the connector reported it. */
	readonly engine?: DevContainerEngine;
}

/** What requested creating a Dev Container environment: Remote Environments, or the agent tool that creates one. */
export type DevContainerEnvironmentOrigin = 'remoteEnvironments' | 'agentTool';

/** Options for {@link IDevContainerAgentHostService.createEnvironment}. */
export interface IDevContainerEnvironmentCreateOptions extends IDevContainerEngineOptions {
	readonly origin: DevContainerEnvironmentOrigin;
	/** Receives the environment once it is listed, before its container starts, e.g. to show its log. */
	readonly onWillConnect?: (environment: IDevContainerEnvironment) => void;
}

/**
 * The Dev Container of a folder on this computer or on an SSH, Tunnel, or WSL host, such as one an editor window opened,
 * listed while it runs or while the folder's container provider has sessions.
 */
export interface IDevContainerFolderContainer {
	/** Address of the container's Agent Host connection, which also identifies it. */
	readonly address: string;
	readonly providerId: string;
	/** The source folder, whose container provider sessions in the container run in. */
	readonly workspaceUri: URI;
	/** Address of the SSH, Tunnel, or WSL host of the folder, or {@link LocalDevContainerEnvironmentHost}. */
	readonly sourceAddress: string;
	/** Whether the container ran when its host was last listed; undefined when that is unknown. */
	readonly running: boolean | undefined;
}

export const IDevContainerAgentHostService = createDecorator<IDevContainerAgentHostService>('devContainerAgentHostService');

/** Coordinates local, SSH, Tunnel, and WSL source workspaces with persistent container-backed Sessions providers. */
export interface IDevContainerAgentHostService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeAvailability: Event<void>;
	registerConnector(connector: IDevContainerAgentHostConnector): IDisposable;
	/** Whether the registered connector can launch this workspace. */
	isAvailable(workspaceUri: URI): Promise<boolean>;
	/** Connects the workspace's container; callers request workspace trust first. */
	connect(workspaceUri: URI, token: CancellationToken, options?: { readonly sandboxEnabled?: boolean; readonly requireRunning?: boolean }): Promise<IDevContainerAgentHostTarget>;
	/** Known Docker support for a workspace's current container, if already connected. */
	getSandboxSupported?(workspaceUri: URI): boolean | undefined;
	/**
	 * The label of the workspace's Dev Container sessions, e.g. `foo [Dev Container on Ubuntu]`, assuming the container
	 * opens the workspace in a folder of the same name, as the default `/workspaces/<folder>` does.
	 */
	getWorkspaceLabel?(workspaceUri: URI): string;
	showLog(workspaceUri: URI): Promise<void>;
	disconnect(workspaceUri: URI): Promise<void>;

	/** Dev Container environments, empty while {@link areDevContainerEnvironmentsEnabled} is false. */
	readonly environments: IObservable<readonly IDevContainerEnvironment[]>;
	/**
	 * {@link LocalDevContainerEnvironmentHost} while a container engine is available on this computer, and the addresses of
	 * connected SSH, Tunnel, and WSL hosts that support Dev Container environments and have a container engine, in both cases
	 * one that new Dev Containers can use (see {@link getNewDevContainerEngines}). Computed while
	 * {@link canUseDevContainerEnvironments} is true, regardless of the experiment-controlled setting.
	 */
	readonly environmentHosts: IObservable<ReadonlySet<string>>;
	/** Creates a Dev Container environment on a host from {@link environmentHosts} and connects to it. */
	createEnvironment(sourceAddress: string, options: IDevContainerEnvironmentCreateOptions): Promise<ICreatedDevContainerEnvironment>;
	/** Removes an environment's container and workspace volume, or only forgets it when its host is no longer configured. */
	deleteEnvironment(address: string): Promise<void>;

	/**
	 * The Dev Containers of folders, empty while {@link isDevContainerDiscoveryEnabled} is false. Running ones are connected
	 * without user action, unless their folder isn't trusted or this window disconnected from them while they ran.
	 */
	readonly folderContainers: IObservable<readonly IDevContainerFolderContainer[]>;
	/** Lists the folder Dev Containers on this computer and on connected hosts again, e.g. as the window gains focus. */
	refreshFolderContainers(): Promise<void>;
}

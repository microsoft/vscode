/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError, getErrorMessage, isCancellationError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { hasKey } from '../../../base/common/types.js';
import { DevContainerCloseConnectionNotification, DevContainerConnectEnvironmentExtensionMethod, DevContainerConnectExtensionMethod, DevContainerConnectFailureNotification, devContainerConnectFailureValidator, devContainerConnectResultValidator, devContainerConnectionParamsValidator, DevContainerDisconnectExtensionMethod, devContainerEnginesResultValidator, devContainerFolderContainersValidator, DevContainerGetEnginesExtensionMethod, DevContainerIsDockerAvailableExtensionMethod, DevContainerListFolderContainersExtensionMethod, DevContainerOutputNotification, DevContainerSandboxSupportNotification, devContainerSandboxSupportValidator, DevContainerRelayCloseNotification, DevContainerRelayMessageNotification, devContainerRelayMessageValidator, DevContainerRelaySendExtensionMethod, DevContainerRemoveEnvironmentExtensionMethod, DevContainerRemoveExtensionMethod, DevContainerStopExtensionMethod, DevContainerUserStateNotification, devContainerUserStateValidator, type IAgentHostExtensionCommandMap } from './agentHostExtensionProtocol.js';
import { DevContainerFolderContainersError, isDevContainerCliInstallStep, isDevContainerConnectConfigFailureCause, isDevContainerConnectFailureCause, isDevContainerEngine, isDevContainerEngineErrorCode, isDevContainerFolderContainersFailureCause, type DevContainerAgentHostSource, type DevContainerFolderContainersFailureCause, type IDevContainerAgentHostConfig, type IDevContainerAgentHostConnectFailure, type IDevContainerAgentHostConnectResult, type IDevContainerAgentHostMainService, type IDevContainerAgentHostOutput, type IDevContainerAgentHostSandboxSupport, type IDevContainerAgentHostUserStateReport, type IDevContainerEngines, type IDevContainerHostFolderContainer } from './devContainerAgentHost.js';
import type { IRelayMessage } from './relayTransport.js';
import { ClientProtocolError, JSON_RPC_INTERNAL_ERROR, ProtocolError } from './state/sessionProtocol.js';

/**
 * Why a host's listing failed: the cause the host sent as error data, `other` for causes this client doesn't know,
 * `hostOutdated` when a host that predates causes replied with its generic internal error, or `hostConnection` when the
 * request failed on this client, e.g., because the connection closed.
 */
function getFolderContainersFailureCause(error: unknown): DevContainerFolderContainersFailureCause {
	if (error instanceof ClientProtocolError) {
		return 'hostConnection';
	}
	if (!(error instanceof ProtocolError)) {
		return 'other';
	}
	const { failureCause } = (typeof error.data === 'object' && error.data !== null ? error.data : {}) as { readonly failureCause?: unknown };
	if (failureCause === undefined) {
		return error.code === JSON_RPC_INTERNAL_ERROR ? 'hostOutdated' : 'other';
	}
	return isDevContainerFolderContainersFailureCause(failureCause) ? failureCause : 'other';
}

/** Adapts the VS Code extension RPCs to the shared-process Dev Container service contract. */
export class DevContainerAgentHostProtocolClient extends Disposable implements IDevContainerAgentHostMainService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidRelayMessage = this._register(new Emitter<IRelayMessage>());
	readonly onDidRelayMessage = this._onDidRelayMessage.event;
	/** Messages arrive whole inside parent notifications, so partial progress can't be attributed to a container. */
	readonly onDidRelayActivity: Event<string> = Event.None;
	private readonly _onDidRelayClose = this._register(new Emitter<string>());
	readonly onDidRelayClose = this._onDidRelayClose.event;
	private readonly _onDidCloseConnection = this._register(new Emitter<string>());
	readonly onDidCloseConnection = this._onDidCloseConnection.event;
	private readonly _onDidOutput = this._register(new Emitter<IDevContainerAgentHostOutput>());
	readonly onDidOutput = this._onDidOutput.event;
	private readonly _onDidChangeSandboxSupport = this._register(new Emitter<IDevContainerAgentHostSandboxSupport>());
	readonly onDidChangeSandboxSupport = this._onDidChangeSandboxSupport.event;
	private readonly _onDidReportUserState = this._register(new Emitter<IDevContainerAgentHostUserStateReport>());
	readonly onDidReportUserState = this._onDidReportUserState.event;
	private readonly _onDidFailConnect = this._register(new Emitter<IDevContainerAgentHostConnectFailure>());
	readonly onDidFailConnect = this._onDidFailConnect.event;
	private readonly _connections = new Map<string, object>();

	constructor(
		private readonly _request: <M extends keyof IAgentHostExtensionCommandMap>(method: M, params: IAgentHostExtensionCommandMap[M]['params']) => Promise<IAgentHostExtensionCommandMap[M]['result']>,
		/** Whether the host supports `getEngines`, see `supportsAgentHostDevContainerEngines`. */
		private readonly _supportsEngines: () => boolean = () => false,
	) {
		super();
	}

	async isDockerAvailable(): Promise<boolean> {
		const result = await this._request(DevContainerIsDockerAvailableExtensionMethod, undefined);
		if (typeof result !== 'boolean') {
			throw new Error('Invalid Dev Container Docker availability response');
		}
		return result;
	}

	/** Callers check `supportsAgentHostDevContainerFolderContainers` first: older hosts reject the request. */
	async listFolderContainers(): Promise<readonly IDevContainerHostFolderContainer[]> {
		let response: unknown;
		try {
			response = await this._request(DevContainerListFolderContainersExtensionMethod, undefined);
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			throw new DevContainerFolderContainersError(getFolderContainersFailureCause(error), getErrorMessage(error));
		}
		const result = devContainerFolderContainersValidator.validate(response);
		if (result.error) {
			throw new DevContainerFolderContainersError('other', 'Invalid Dev Container folder containers response');
		}
		return result.content.flatMap(({ folder, running, engine }) => engine === undefined ? [{ folder, running }] : isDevContainerEngine(engine) ? [{ folder, running, engine }] : []);
	}

	async getEngines(source?: DevContainerAgentHostSource): Promise<IDevContainerEngines> {
		if (!this._supportsEngines()) {
			return { available: await this.isDockerAvailable() ? ['docker'] : [] };
		}
		if (source !== undefined && typeof source !== 'string' && !hasKey(source, { environmentId: true })) {
			throw new Error('Dev Container samples are only supported on local Docker hosts.');
		}
		const response = await this._request(DevContainerGetEnginesExtensionMethod, source === undefined ? {} : typeof source === 'string' ? { workspaceFolder: source } : { environmentId: source.environmentId });
		const result = devContainerEnginesResultValidator.validate(response);
		if (result.error) {
			throw new Error('Invalid Dev Container engines response');
		}
		const available = result.content.available.filter(isDevContainerEngine);
		const existing = result.content.existing;
		return { available, ...(isDevContainerEngine(existing) && available.includes(existing) ? { existing } : {}) };
	}

	async connect(config: IDevContainerAgentHostConfig): Promise<IDevContainerAgentHostConnectResult> {
		if (hasKey(config, { sampleId: true })) {
			throw new Error('Dev Container samples are only supported on local Docker hosts.');
		}
		if (config.engine !== undefined && config.engine !== 'docker' && !this._supportsEngines()) {
			throw new Error('This remote Agent Host only supports Docker for Dev Containers.');
		}
		if (this._connections.has(config.connectionId)) {
			throw new Error('Dev Container connectionId is already in use');
		}
		const generation = {};
		this._connections.set(config.connectionId, generation);
		try {
			const response = hasKey(config, { environmentId: true })
				? await this._request(DevContainerConnectEnvironmentExtensionMethod, config)
				: await this._request(DevContainerConnectExtensionMethod, config);
			const result = devContainerConnectResultValidator.validate(response);
			if (result.error || result.content.connectionId !== config.connectionId || !result.content.address || !result.content.remoteWorkspaceFolder || result.content.hostWorkspaceFolder === '') {
				throw new Error('Invalid Dev Container connection response');
			}
			if (this._connections.get(config.connectionId) !== generation) {
				throw new CancellationError();
			}
			return result.content;
		} catch (error) {
			if (this._connections.get(config.connectionId) === generation) {
				this._connections.delete(config.connectionId);
			}
			throw error;
		}
	}

	async disconnect(connectionId: string): Promise<void> {
		if (this._connections.delete(connectionId)) {
			await this._request(DevContainerDisconnectExtensionMethod, { connectionId });
		}
	}

	async stopContainer(workspaceFolder: DevContainerAgentHostSource): Promise<boolean> {
		if (typeof workspaceFolder !== 'string') {
			throw new Error('Only workspace Dev Containers can be stopped on remote hosts.');
		}
		const result = await this._request(DevContainerStopExtensionMethod, { workspaceFolder });
		if (typeof result !== 'boolean') {
			throw new Error('Invalid Dev Container stop response');
		}
		return result;
	}

	async removeContainer(workspaceFolder: DevContainerAgentHostSource): Promise<boolean> {
		if (typeof workspaceFolder !== 'string' && !hasKey(workspaceFolder, { environmentId: true })) {
			throw new Error('Dev Container samples are only supported on local Docker hosts.');
		}
		const result = typeof workspaceFolder === 'string'
			? await this._request(DevContainerRemoveExtensionMethod, { workspaceFolder })
			: await this._request(DevContainerRemoveEnvironmentExtensionMethod, { environmentId: workspaceFolder.environmentId });
		if (typeof result !== 'boolean') {
			throw new Error('Invalid Dev Container remove response');
		}
		return result;
	}

	async relaySend(connectionId: string, data: string): Promise<void> {
		if (!this._connections.has(connectionId)) {
			throw new Error('Dev Container relay is not connected');
		}
		await this._request(DevContainerRelaySendExtensionMethod, { connectionId, data });
	}

	handleNotification(method: string, params: unknown): boolean {
		switch (method) {
			case DevContainerSandboxSupportNotification: {
				const result = devContainerSandboxSupportValidator.validate(params);
				if (!result.error && this._connections.has(result.content.connectionId)) {
					this._onDidChangeSandboxSupport.fire(result.content);
				}
				return true;
			}
			case DevContainerUserStateNotification: {
				const result = devContainerUserStateValidator.validate(params);
				if (!result.error && this._connections.has(result.content.connectionId)) {
					this._onDidReportUserState.fire(result.content);
				}
				return true;
			}
			case DevContainerConnectFailureNotification: {
				const result = devContainerConnectFailureValidator.validate(params);
				if (!result.error && this._connections.has(result.content.connectionId)) {
					const { connectionId, stage, cause, configCause, engineErrorCode, cliInstallStep } = result.content;
					this._onDidFailConnect.fire({
						connectionId,
						stage,
						...cause !== undefined ? { cause: isDevContainerConnectFailureCause(cause) ? cause : 'other' } : {},
						// Telemetry reports only fixed identifiers, so other values from the host are unknown or dropped.
						...isDevContainerConnectConfigFailureCause(configCause) ? { configCause } : {},
						...engineErrorCode !== undefined ? { engineErrorCode: isDevContainerEngineErrorCode(engineErrorCode) ? engineErrorCode : 'unknown' } : {},
						...isDevContainerCliInstallStep(cliInstallStep) ? { cliInstallStep } : {},
					});
				}
				return true;
			}
			case DevContainerRelayMessageNotification:
			case DevContainerOutputNotification: {
				const result = devContainerRelayMessageValidator.validate(params);
				if (!result.error && this._connections.has(result.content.connectionId)) {
					(method === DevContainerRelayMessageNotification ? this._onDidRelayMessage : this._onDidOutput).fire(result.content);
				}
				return true;
			}
			case DevContainerRelayCloseNotification:
			case DevContainerCloseConnectionNotification: {
				const result = devContainerConnectionParamsValidator.validate(params);
				if (!result.error && this._connections.has(result.content.connectionId)) {
					if (method === DevContainerRelayCloseNotification) {
						this._onDidRelayClose.fire(result.content.connectionId);
					} else {
						this._connections.delete(result.content.connectionId);
						this._onDidCloseConnection.fire(result.content.connectionId);
					}
				}
				return true;
			}
			default:
				return false;
		}
	}

	connectionClosed(): void {
		const ids = [...this._connections.keys()];
		this._connections.clear();
		for (const id of ids) {
			this._onDidRelayClose.fire(id);
			this._onDidCloseConnection.fire(id);
		}
	}

	override dispose(): void {
		this.connectionClosed();
		super.dispose();
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError, isCancellationError } from '../../../base/common/errors.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { Schemas } from '../../../base/common/network.js';
import { isAbsolute } from '../../../base/common/path.js';
import { OperatingSystem, OS } from '../../../base/common/platform.js';
import { URI, uriToFsPath } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { hasKey } from '../../../base/common/types.js';
import type { IValidator } from '../../../base/common/validation.js';
import { ILogService } from '../../log/common/log.js';
import { DevContainerCloseConnectionNotification, DevContainerConnectEnvironmentExtensionMethod, devContainerConnectEnvironmentParamsValidator, DevContainerConnectExtensionMethod, DevContainerConnectFailureNotification, devContainerConnectParamsValidator, devContainerConnectionParamsValidator, DevContainerDisconnectExtensionMethod, devContainerEnvironmentParamsValidator, DevContainerGetEnginesExtensionMethod, devContainerGetEnginesParamsValidator, DevContainerIsDockerAvailableExtensionMethod, DevContainerListFolderContainersExtensionMethod, DevContainerOutputNotification, DevContainerSandboxSupportNotification, DevContainerRelayCloseNotification, DevContainerRelayMessageNotification, devContainerRelayMessageValidator, DevContainerRelaySendExtensionMethod, DevContainerRemoveEnvironmentExtensionMethod, DevContainerRemoveExtensionMethod, DevContainerStopExtensionMethod, DevContainerUserStateNotification, devContainerWorkspaceParamsValidator, type IAgentHostExtensionNotificationMap } from '../common/agentHostExtensionProtocol.js';
import { getDevContainerEngines, getDevContainerFolderContainersFailureCause, IDevContainerAgentHostMainService, isValidDevContainerConnectionName, type IDevContainerAgentHostConfig, type IDevContainerAgentHostConnectResult } from '../common/devContainerAgentHost.js';
import { devContainerEnvironmentImages, isDevContainerEnvironmentId } from '../common/devContainerEnvironments.js';
import { AhpErrorCodes, JsonRpcErrorCodes, ProtocolError } from '../common/state/sessionProtocol.js';

interface IConnection {
	readonly id: string;
	readonly clientId: string;
	started: boolean;
}

/** Converts a remote URI path using the host's OS, preserving POSIX paths that resemble drive letters. */
export function normalizeDevContainerWorkspaceFolder(workspaceFolder: string, os: OperatingSystem): string {
	if (os !== OperatingSystem.Windows) {
		return workspaceFolder;
	}
	const path = workspaceFolder.startsWith('/') && !workspaceFolder.startsWith('//')
		? uriToFsPath(URI.from({ scheme: Schemas.file, path: workspaceFolder }), true)
		: workspaceFolder;
	return path.replace(/\//g, '\\');
}

/** Owns one transport's container launches; wire IDs never reach the shared launcher. */
export class DevContainerAgentHostProtocol extends Disposable {
	private readonly _connections = new Map<string, IConnection>();
	private readonly _connectionsById = new Map<string, IConnection>();
	private _disposed = false;

	constructor(
		private readonly _requestTrust: (workspace: string) => Promise<boolean>,
		private readonly _notify: <M extends keyof IAgentHostExtensionNotificationMap>(method: M, params: IAgentHostExtensionNotificationMap[M]) => void,
		@IDevContainerAgentHostMainService private readonly _service: IDevContainerAgentHostMainService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(_service.onDidRelayMessage(event => this._forward(DevContainerRelayMessageNotification, event)));
		this._register(_service.onDidOutput(event => this._forward(DevContainerOutputNotification, event)));
		if (_service.onDidChangeSandboxSupport) {
			this._register(_service.onDidChangeSandboxSupport(event => this._forward(DevContainerSandboxSupportNotification, event)));
		}
		if (_service.onDidReportUserState) {
			this._register(_service.onDidReportUserState(event => this._forward(DevContainerUserStateNotification, event)));
		}
		if (_service.onDidFailConnect) {
			this._register(_service.onDidFailConnect(event => this._forward(DevContainerConnectFailureNotification, event)));
		}
		this._register(_service.onDidRelayClose(id => this._forward(DevContainerRelayCloseNotification, { connectionId: id })));
		this._register(_service.onDidCloseConnection(id => {
			this._forward(DevContainerCloseConnectionNotification, { connectionId: id });
			const connection = this._connectionsById.get(id);
			if (connection) {
				this._release(connection);
			}
		}));
	}

	handleRequest(method: string, params: unknown): Promise<unknown> | undefined {
		switch (method) {
			case DevContainerIsDockerAvailableExtensionMethod:
			case DevContainerListFolderContainersExtensionMethod:
			case DevContainerGetEnginesExtensionMethod:
			case DevContainerConnectExtensionMethod:
			case DevContainerConnectEnvironmentExtensionMethod:
			case DevContainerDisconnectExtensionMethod:
			case DevContainerStopExtensionMethod:
			case DevContainerRemoveExtensionMethod:
			case DevContainerRemoveEnvironmentExtensionMethod:
			case DevContainerRelaySendExtensionMethod:
				return this._handleRequest(method, params);
			default:
				return undefined;
		}
	}

	private async _handleRequest(method: string, params: unknown): Promise<unknown> {
		if (this._disposed) {
			throw new CancellationError();
		}
		switch (method) {
			case DevContainerIsDockerAvailableExtensionMethod:
				if (params !== undefined && params !== null) {
					throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'isDockerAvailable does not accept params');
				}
				return this._service.isDockerAvailable();
			case DevContainerListFolderContainersExtensionMethod:
				if (params !== undefined && params !== null) {
					throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'listFolderContainers does not accept params');
				}
				// Listing reads container labels only, so like Docker availability it needs no workspace trust.
				try {
					return await (this._service.listFolderContainers?.() ?? []);
				} catch (error) {
					// The cause crosses the protocol as error data, which older clients ignore; a cancellation means every engine stalled.
					const failureCause = isCancellationError(error) ? 'timeout' : getDevContainerFolderContainersFailureCause(error) ?? 'other';
					throw new ProtocolError(JsonRpcErrorCodes.InternalError, error instanceof Error ? error.stack ?? error.message : String(error), { failureCause });
				}
			case DevContainerGetEnginesExtensionMethod: {
				const result = devContainerGetEnginesParamsValidator.validate(params ?? {});
				if (result.error) {
					throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, result.error.message);
				}
				const { workspaceFolder, environmentId } = result.content;
				if (workspaceFolder !== undefined && environmentId !== undefined) {
					throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Only one of workspaceFolder and environmentId may be given');
				}
				if (environmentId !== undefined) {
					if (!isDevContainerEnvironmentId(environmentId)) {
						throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'environmentId must be a valid identifier');
					}
					return getDevContainerEngines(this._service, { environmentId });
				}
				return getDevContainerEngines(this._service, workspaceFolder !== undefined ? this._validateWorkspace({ workspaceFolder }).workspaceFolder : undefined);
			}
			case DevContainerConnectExtensionMethod: {
				const config = this._validate(devContainerConnectParamsValidator, params);
				const workspaceFolder = normalizeDevContainerWorkspaceFolder(config.workspaceFolder, OS);
				if (!isAbsolute(workspaceFolder) || workspaceFolder.includes('\0') || !isValidDevContainerConnectionName(config.name)) {
					throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'workspaceFolder must be an absolute host path and name must be non-empty');
				}
				return this._connect({ connectionId: config.connectionId, name: config.name, ...(config.resume !== undefined ? { resume: config.resume } : {}), ...(config.sandboxEnabled !== undefined ? { sandboxEnabled: config.sandboxEnabled } : {}), ...(config.persistUserState !== undefined ? { persistUserState: config.persistUserState } : {}), ...(config.requireRunning !== undefined ? { requireRunning: config.requireRunning } : {}), ...(config.engine !== undefined ? { engine: config.engine } : {}), workspaceFolder });
			}
			case DevContainerConnectEnvironmentExtensionMethod: {
				const config = this._validate(devContainerConnectEnvironmentParamsValidator, params);
				if (!isDevContainerEnvironmentId(config.environmentId) || !devContainerEnvironmentImages.includes(config.image) || !isValidDevContainerConnectionName(config.name)) {
					throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'environmentId must be a valid identifier, image must be supported, and name must be non-empty');
				}
				return this._connect({ connectionId: config.connectionId, name: config.name, ...(config.resume !== undefined ? { resume: config.resume } : {}), ...(config.sandboxEnabled !== undefined ? { sandboxEnabled: config.sandboxEnabled } : {}), ...(config.persistUserState !== undefined ? { persistUserState: config.persistUserState } : {}), ...(config.engine !== undefined ? { engine: config.engine } : {}), environmentId: config.environmentId, image: config.image });
			}
			case DevContainerRemoveEnvironmentExtensionMethod: {
				const result = devContainerEnvironmentParamsValidator.validate(params);
				if (result.error || !isDevContainerEnvironmentId(result.content.environmentId)) {
					throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, result.error?.message ?? 'environmentId must be a valid identifier');
				}
				return this._service.removeContainer({ environmentId: result.content.environmentId });
			}
			case DevContainerDisconnectExtensionMethod: {
				const { connectionId } = this._validate(devContainerConnectionParamsValidator, params);
				const connection = this._getConnection(connectionId);
				this._release(connection);
				await this._service.disconnect(connection.id);
				return;
			}
			case DevContainerStopExtensionMethod:
			case DevContainerRemoveExtensionMethod: {
				const { workspaceFolder: path } = this._validateWorkspace(params);
				if (!await this._requestTrust(path)) {
					throw new ProtocolError(AhpErrorCodes.PermissionDenied, 'Workspace trust is required to manage a Dev Container');
				}
				if (this._disposed) {
					throw new CancellationError();
				}
				return method === DevContainerStopExtensionMethod ? this._service.stopContainer(path) : this._service.removeContainer(path);
			}
			case DevContainerRelaySendExtensionMethod: {
				const { connectionId, data } = this._validate(devContainerRelayMessageValidator, params);
				const connection = this._getConnection(connectionId);
				if (!connection.started) {
					throw new ProtocolError(AhpErrorCodes.NotFound, 'Dev Container relay is not connected');
				}
				await this._service.relaySend(connection.id, data);
				return;
			}
			default:
				throw new ProtocolError(JsonRpcErrorCodes.MethodNotFound, `Method not found: ${method}`);
		}
	}

	private _validate<T extends { connectionId: string }>(validator: IValidator<T>, params: unknown): T {
		const result = validator.validate(params);
		if (result.error) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, result.error.message);
		}
		if (!result.content.connectionId.trim() || result.content.connectionId.length > 256 || result.content.connectionId.includes('\0')) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'connectionId must be a non-empty identifier');
		}
		return result.content;
	}

	private _validateWorkspace(params: unknown): { workspaceFolder: string } {
		const result = devContainerWorkspaceParamsValidator.validate(params);
		if (result.error) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, result.error.message);
		}
		const workspaceFolder = normalizeDevContainerWorkspaceFolder(result.content.workspaceFolder, OS);
		if (!isAbsolute(workspaceFolder) || workspaceFolder.includes('\0')) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'workspaceFolder must be an absolute host path');
		}
		return { workspaceFolder };
	}

	private _getConnection(id: string): IConnection {
		const connection = this._connections.get(id);
		if (!connection) {
			throw new ProtocolError(AhpErrorCodes.NotFound, 'Dev Container connection is not owned by this client');
		}
		return connection;
	}

	private async _connect(config: IDevContainerAgentHostConfig): Promise<IDevContainerAgentHostConnectResult> {
		if (this._connections.has(config.connectionId)) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Dev Container connectionId is already in use');
		}
		const connection: IConnection = { id: generateUuid(), clientId: config.connectionId, started: false };
		this._connections.set(connection.clientId, connection);
		this._connectionsById.set(connection.id, connection);
		try {
			// Environments start from a supported image and have no host folder to trust.
			if (hasKey(config, { workspaceFolder: true }) && !await this._requestTrust(config.workspaceFolder)) {
				throw new ProtocolError(AhpErrorCodes.PermissionDenied, 'Workspace trust is required to start a Dev Container');
			}
			this._checkCurrent(connection);
			connection.started = true;
			const result = await this._service.connect({ ...config, connectionId: connection.id });
			this._checkCurrent(connection);
			return { ...result, connectionId: connection.clientId };
		} catch (error) {
			this._release(connection);
			if (connection.started) {
				await this._disconnect(connection.id);
			}
			throw error;
		}
	}

	private _checkCurrent(connection: IConnection): void {
		if (this._disposed || this._connections.get(connection.clientId) !== connection) {
			throw new CancellationError();
		}
	}

	private _release(connection: IConnection): void {
		if (this._connections.get(connection.clientId) === connection) {
			this._connections.delete(connection.clientId);
		}
		this._connectionsById.delete(connection.id);
	}

	private _forward<M extends Extract<keyof IAgentHostExtensionNotificationMap, `vscode/devContainers/${string}`>>(method: M, event: IAgentHostExtensionNotificationMap[M]): void {
		const connection = this._connectionsById.get(event.connectionId);
		if (connection && !this._disposed) {
			this._notify(method, { ...event, connectionId: connection.clientId });
		}
	}

	private async _disconnect(id: string): Promise<void> {
		try {
			await this._service.disconnect(id);
		} catch (error) {
			this._logService.error('[DevContainerAgentHostProtocol] Disconnect failed', error);
		}
	}

	override dispose(): void {
		this._disposed = true;
		for (const connection of this._connections.values()) {
			if (connection.started) {
				void this._disconnect(connection.id);
			}
		}
		this._connections.clear();
		this._connectionsById.clear();
		super.dispose();
	}
}

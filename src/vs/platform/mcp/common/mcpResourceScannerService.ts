/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { assertNever } from '../../../base/common/assert.js';
import { Queue } from '../../../base/common/async.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { IStringDictionary } from '../../../base/common/collections.js';
import { Event } from '../../../base/common/event.js';
import { parse, ParseError } from '../../../base/common/json.js';
import { getParseErrorMessage } from '../../../base/common/jsonErrorMessages.js';
import { applyEdits, setProperty } from '../../../base/common/jsonEdit.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../base/common/map.js';
import { equals } from '../../../base/common/objects.js';
import { isObject, Mutable } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { ConfigurationTarget, ConfigurationTargetToString } from '../../configuration/common/configuration.js';
import { parseConfigurationVariable } from '../../configuration/common/configurationVariables.js';
import { FileOperationError, FileOperationResult, IFileContent, IFileService, toFileOperationResult } from '../../files/common/files.js';
import { InstantiationType, registerSingleton } from '../../instantiation/common/extensions.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IUriIdentityService } from '../../uriIdentity/common/uriIdentity.js';
import { toCopilotMcpServerConfiguration } from './mcpCopilotConfiguration.js';
import { getCopilotGlobalMcpConfigurationError, parseCopilotGlobalMcpConfiguration } from './mcpCopilotGlobalConfiguration.js';
import { IInstallableMcpServer } from './mcpManagement.js';
import { ICommonMcpServerConfiguration, IMcpSandboxConfiguration, IMcpServerConfiguration, IMcpServerVariable, IMcpStdioServerConfiguration, McpServerType } from './mcpPlatformTypes.js';
import { getWorkspaceRootMcpConfigurationError, McpResourceFormat, parseWorkspaceRootMcpConfiguration } from './mcpWorkspaceConfiguration.js';

interface IScannedMcpServers {
	servers?: IStringDictionary<Mutable<IMcpServerConfiguration>>;
	inputs?: IMcpServerVariable[];
	sandbox?: IMcpSandboxConfiguration;
}

interface IOldScannedMcpServer {
	id: string;
	name: string;
	version?: string;
	gallery?: boolean;
	config: Mutable<IMcpServerConfiguration>;
}

interface IScannedWorkspaceMcpServers {
	settings?: {
		mcp?: IScannedMcpServers;
	};
}

export type McpResourceTarget = ConfigurationTarget.USER | ConfigurationTarget.WORKSPACE | ConfigurationTarget.WORKSPACE_FOLDER;

export const IMcpResourceScannerService = createDecorator<IMcpResourceScannerService>('IMcpResourceScannerService');
export interface IMcpResourceScannerService {
	readonly _serviceBrand: undefined;
	scanMcpServers(mcpResource: URI, target?: McpResourceTarget, format?: McpResourceFormat): Promise<IScannedMcpServers>;
	addMcpServers(servers: IInstallableMcpServer[], mcpResource: URI, target?: McpResourceTarget, format?: McpResourceFormat): Promise<void>;
	/**
	 * Updates an existing server. For `.mcp.json` and Copilot Global files only the properties
	 * that differ between {@link previous} and {@link config} are edited, so properties VS Code
	 * does not know about (such as the Copilot CLI's `tools`) are preserved.
	 */
	updateMcpServer(name: string, previous: IMcpServerConfiguration, config: IMcpServerConfiguration, mcpResource: URI, target?: McpResourceTarget, format?: McpResourceFormat): Promise<void>;
	updateSandboxConfig(updateFn: (data: IScannedMcpServers) => IScannedMcpServers, mcpResource: URI, target?: McpResourceTarget, format?: McpResourceFormat): Promise<void>;
	/** Removes servers and their unreferenced input definitions, preserving unrelated inputs and dependencies of retained inputs. */
	removeMcpServers(serverNames: string[], mcpResource: URI, target?: McpResourceTarget, format?: McpResourceFormat, preserveInputIds?: readonly string[]): Promise<void>;
}

export class McpResourceScannerService extends Disposable implements IMcpResourceScannerService {
	readonly _serviceBrand: undefined;

	private readonly resourcesAccessQueueMap = new ResourceMap<Queue<IScannedMcpServers>>();

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IUriIdentityService protected readonly uriIdentityService: IUriIdentityService,
	) {
		super();
	}

	async scanMcpServers(mcpResource: URI, target?: McpResourceTarget, format = McpResourceFormat.Vscode): Promise<IScannedMcpServers> {
		if (format === McpResourceFormat.WorkspaceRoot) {
			return this.withWorkspaceRootMcpServers(mcpResource);
		}
		if (format === McpResourceFormat.CopilotGlobal) {
			return this.withCopilotGlobalMcpServers(mcpResource);
		}
		return this.withProfileMcpServers(mcpResource, target);
	}

	async addMcpServers(servers: IInstallableMcpServer[], mcpResource: URI, target?: McpResourceTarget, format = McpResourceFormat.Vscode): Promise<void> {
		if (format === McpResourceFormat.WorkspaceRoot) {
			for (const server of servers) {
				const error = getWorkspaceRootMcpConfigurationError(server);
				if (error) {
					throw new Error(error);
				}
			}
			await this.withWorkspaceRootMcpServers(mcpResource, (content, wrapped) => {
				for (const { name, config } of servers) {
					if (!wrapped && name === 'mcpServers') {
						throw new Error(localize('reservedWorkspaceRootMcpServerName', "To add a server named 'mcpServers', first wrap the existing servers in an 'mcpServers' object in .mcp.json."));
					}
					content = this.editWorkspaceRootMcpServer(content, wrapped, name, config);
				}
				return content;
			});
			return;
		}
		if (format === McpResourceFormat.CopilotGlobal) {
			const copilotServers = servers.map(server => {
				const error = getCopilotGlobalMcpConfigurationError(server);
				if (error) {
					throw new Error(localize('invalidCopilotGlobalMcpServerForWrite', "Cannot add Copilot Global MCP server '{0}': {1}", server.name, error));
				}
				return { name: server.name, config: toCopilotMcpServerConfiguration(server.config) };
			});
			await this.withCopilotGlobalMcpServers(mcpResource, content => {
				for (const { name, config } of copilotServers) {
					content = this.editJsonProperty(content, ['mcpServers', name], config);
				}
				return content;
			});
			return;
		}
		await this.withProfileMcpServers(mcpResource, target, scannedMcpServers => {
			let updatedInputs = scannedMcpServers.inputs ?? [];
			const existingServers = scannedMcpServers.servers ?? {};
			for (const { name, config, inputs } of servers) {
				existingServers[name] = config;
				if (inputs) {
					const existingInputIds = new Set(updatedInputs.map(input => input.id));
					const newInputs = inputs.filter(input => !existingInputIds.has(input.id));
					updatedInputs = [...updatedInputs, ...newInputs];
				}
			}
			return { servers: existingServers, inputs: updatedInputs, sandbox: scannedMcpServers.sandbox };
		});
	}

	async updateMcpServer(name: string, previous: IMcpServerConfiguration, config: IMcpServerConfiguration, mcpResource: URI, target?: McpResourceTarget, format = McpResourceFormat.Vscode): Promise<void> {
		const notFound = () => new Error(localize('mcpServerToUpdateNotFound', "The MCP server '{0}' no longer exists in {1}.", name, mcpResource.toString(true)));
		if (format === McpResourceFormat.CopilotGlobal) {
			const error = getCopilotGlobalMcpConfigurationError({ name, config: getEditedMcpServerConfiguration(previous, config) });
			if (error) {
				throw new Error(error);
			}
			const entry = toCopilotGlobalMcpServerEntry(config);
			const edits = withServerTypeEdits(getChangedProperties(toCopilotGlobalMcpServerEntry(previous), entry), previous, config, Reflect.get(entry, 'type'), undefined);
			await this.withCopilotGlobalMcpServers(mcpResource, (content, servers) => {
				if (!Object.hasOwn(servers, name)) {
					throw notFound();
				}
				for (const [key, value] of edits) {
					content = this.editJsonProperty(content, ['mcpServers', name, key], value);
				}
				return content;
			});
			return;
		}
		if (format === McpResourceFormat.WorkspaceRoot) {
			const error = getWorkspaceRootMcpConfigurationError({ name, config: getEditedMcpServerConfiguration(previous, config) });
			if (error) {
				throw new Error(error);
			}
			const edits = withServerTypeEdits(getChangedProperties(previous, config), previous, config, config.type, config.type === McpServerType.REMOTE ? config.transport : undefined);
			await this.withWorkspaceRootMcpServers(mcpResource, (content, wrapped, servers) => {
				if (!Object.hasOwn(servers, name)) {
					throw notFound();
				}
				for (const [key, value] of edits) {
					content = this.editJsonProperty(content, wrapped ? ['mcpServers', name, key] : [name, key], value);
				}
				return content;
			});
			return;
		}
		await this.withProfileMcpServers(mcpResource, target, scannedMcpServers => {
			if (!scannedMcpServers.servers?.[name]) {
				throw notFound();
			}
			scannedMcpServers.servers[name] = config;
			return scannedMcpServers;
		});
	}

	async updateSandboxConfig(updateFn: (data: IScannedMcpServers) => IScannedMcpServers, mcpResource: URI, target?: McpResourceTarget, format = McpResourceFormat.Vscode): Promise<void> {
		if (format === McpResourceFormat.WorkspaceRoot) {
			throw new Error(localize('unsupportedWorkspaceRootMcpSandbox', "Sandbox configuration is not supported in .mcp.json. Use .vscode/mcp.json instead."));
		}
		if (format === McpResourceFormat.CopilotGlobal) {
			throw new Error(localize('unsupportedCopilotGlobalMcpSandbox', "Sandbox configuration is not supported in Copilot Global MCP configuration."));
		}
		await this.withProfileMcpServers(mcpResource, target, updateFn);
	}

	async removeMcpServers(serverNames: string[], mcpResource: URI, target?: McpResourceTarget, format = McpResourceFormat.Vscode, preserveInputIds?: readonly string[]): Promise<void> {
		if (format === McpResourceFormat.CopilotGlobal) {
			await this.withCopilotGlobalMcpServers(mcpResource, content => {
				for (const name of serverNames) {
					content = this.editJsonProperty(content, ['mcpServers', name], undefined);
				}
				return content;
			});
			return;
		}
		if (format === McpResourceFormat.WorkspaceRoot) {
			await this.withWorkspaceRootMcpServers(mcpResource, (content, wrapped) => {
				for (const name of serverNames) {
					content = this.editWorkspaceRootMcpServer(content, wrapped, name, undefined);
				}
				return content;
			});
			return;
		}
		await this.withProfileMcpServers(mcpResource, target, scannedMcpServers => {
			const removedInputs = new Set<string>();
			for (const serverName of serverNames) {
				if (scannedMcpServers.servers?.[serverName]) {
					collectMcpInputIds(scannedMcpServers.servers[serverName], removedInputs);
					delete scannedMcpServers.servers[serverName];
				}
			}
			if (removedInputs.size && scannedMcpServers.inputs) {
				const remainingInputs = new Set(preserveInputIds);
				for (const server of Object.values(scannedMcpServers.servers ?? {})) {
					collectMcpInputIds(server, remainingInputs);
				}
				collectMcpInputIds(scannedMcpServers.sandbox, remainingInputs);
				for (const input of scannedMcpServers.inputs) {
					if (!removedInputs.has(input.id)) {
						remainingInputs.add(input.id);
					}
				}
				// Set iteration also visits newly discovered dependencies, without revisiting cycles.
				for (const id of remainingInputs) {
					collectMcpInputIds(scannedMcpServers.inputs.filter(input => input.id === id), remainingInputs);
				}
				scannedMcpServers.inputs = scannedMcpServers.inputs.filter(input => !removedInputs.has(input.id) || remainingInputs.has(input.id));
			}
			return scannedMcpServers;
		});
	}

	private withWorkspaceRootMcpServers(mcpResource: URI, update?: (content: string, wrapped: boolean, servers: Record<string, IMcpServerConfiguration>) => string): Promise<IScannedMcpServers> {
		return this.withSharedMcpServersFile(
			mcpResource,
			parseWorkspaceRootMcpConfiguration,
			localize('workspaceRootMcpConfigurationChanged', "The .mcp.json file changed while updating MCP servers. Please try again."),
			update && ((content, { wrapped, servers }) => update(content, wrapped, servers)),
		);
	}

	private withCopilotGlobalMcpServers(mcpResource: URI, update?: (content: string, servers: Record<string, IMcpServerConfiguration>) => string): Promise<IScannedMcpServers> {
		return this.withSharedMcpServersFile(
			mcpResource,
			content => ({ servers: parseCopilotGlobalMcpConfiguration(content) }),
			localize('copilotGlobalMcpConfigurationChanged', "The Copilot Global MCP configuration changed while updating servers. Please try again."),
			update && ((content, { servers }) => update(content, servers)),
		);
	}

	private withSharedMcpServersFile<T extends { readonly servers: Record<string, IMcpServerConfiguration> }>(
		mcpResource: URI,
		parseServers: (content: string) => T,
		changedMessage: string,
		update: ((content: string, parsed: T) => string) | undefined,
	): Promise<IScannedMcpServers> {
		return this.getResourceAccessQueue(this.uriIdentityService.asCanonicalUri(mcpResource)).queue(async () => {
			let file: IFileContent | undefined;
			try {
				file = await this.fileService.readFile(mcpResource);
			} catch (error) {
				if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
					throw error;
				}
			}
			const content = file?.value.toString() ?? '{\n\t"mcpServers": {}\n}\n';
			let parsed = parseServers(content);
			const updated = update?.(content, parsed) ?? content;
			if (updated !== content) {
				parsed = parseServers(updated);
				if (file) {
					const current = await this.fileService.readFile(mcpResource);
					if (current.value.toString() !== content) {
						throw new FileOperationError(changedMessage, FileOperationResult.FILE_MODIFIED_SINCE);
					}
					await this.fileService.writeFile(mcpResource, VSBuffer.fromString(updated), { etag: current.etag, mtime: current.mtime });
				} else {
					await this.fileService.createFile(mcpResource, VSBuffer.fromString(updated), { overwrite: false });
				}
			}
			return { servers: parsed.servers };
		});
	}

	private editWorkspaceRootMcpServer(content: string, wrapped: boolean, name: string, config: IMcpServerConfiguration | undefined): string {
		return this.editJsonProperty(content, wrapped ? ['mcpServers', name] : [name], config);
	}

	private editJsonProperty(content: string, path: (string | number)[], value: unknown): string {
		const indentation = /^(?<indentation>[ \t]+)"/m.exec(content)?.groups?.indentation;
		const insertSpaces = indentation !== undefined && !indentation.includes('\t');
		return applyEdits(content, setProperty(content, path, value, {
			insertSpaces,
			tabSize: insertSpaces ? indentation.length : 1,
			eol: content.includes('\r\n') ? '\r\n' : '\n',
		}));
	}

	private async withProfileMcpServers(mcpResource: URI, target?: McpResourceTarget, updateFn?: (data: IScannedMcpServers) => IScannedMcpServers): Promise<IScannedMcpServers> {
		return this.getResourceAccessQueue(mcpResource)
			.queue(async (): Promise<IScannedMcpServers> => {
				target = target ?? ConfigurationTarget.USER;
				let scannedMcpServers: IScannedMcpServers = {};
				try {
					const content = await this.fileService.readFile(mcpResource);
					const errors: ParseError[] = [];
					const result = parse(content.value.toString(), errors, { allowTrailingComma: true, allowEmptyContent: true }) || {};
					if (errors.length > 0) {
						throw new Error('Failed to parse scanned MCP servers: ' + errors.map(e => `[${e.offset}, ${e.length}] ${getParseErrorMessage(e.error)}`).join(', '));
					}

					if (target === ConfigurationTarget.USER) {
						scannedMcpServers = this.fromUserMcpServers(result);
					} else if (target === ConfigurationTarget.WORKSPACE_FOLDER) {
						scannedMcpServers = this.fromWorkspaceFolderMcpServers(result);
					} else if (target === ConfigurationTarget.WORKSPACE) {
						const workspaceScannedMcpServers: IScannedWorkspaceMcpServers = result;
						if (workspaceScannedMcpServers.settings?.mcp) {
							scannedMcpServers = this.fromWorkspaceFolderMcpServers(workspaceScannedMcpServers.settings?.mcp);
						}
					}
				} catch (error) {
					if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
						throw error;
					}
				}
				if (updateFn) {
					scannedMcpServers = updateFn(scannedMcpServers ?? {});

					if (target === ConfigurationTarget.USER) {
						await this.writeScannedMcpServers(mcpResource, scannedMcpServers);
					} else if (target === ConfigurationTarget.WORKSPACE_FOLDER) {
						await this.writeScannedMcpServersToWorkspaceFolder(mcpResource, scannedMcpServers);
					} else if (target === ConfigurationTarget.WORKSPACE) {
						await this.writeScannedMcpServersToWorkspace(mcpResource, scannedMcpServers);
					} else {
						assertNever(target, `Invalid Target: ${ConfigurationTargetToString(target)}`);
					}
				}
				return scannedMcpServers;
			});
	}

	private async writeScannedMcpServers(mcpResource: URI, scannedMcpServers: IScannedMcpServers): Promise<void> {
		if ((scannedMcpServers.servers && Object.keys(scannedMcpServers.servers).length > 0)
			|| (scannedMcpServers.inputs && scannedMcpServers.inputs.length > 0)
			|| scannedMcpServers.sandbox !== undefined) {
			await this.fileService.writeFile(mcpResource, VSBuffer.fromString(JSON.stringify(scannedMcpServers, null, '\t')));
		} else {
			await this.fileService.del(mcpResource);
		}
	}

	private async writeScannedMcpServersToWorkspaceFolder(mcpResource: URI, scannedMcpServers: IScannedMcpServers): Promise<void> {
		await this.fileService.writeFile(mcpResource, VSBuffer.fromString(JSON.stringify(scannedMcpServers, null, '\t')));
	}

	private async writeScannedMcpServersToWorkspace(mcpResource: URI, scannedMcpServers: IScannedMcpServers): Promise<void> {
		let scannedWorkspaceMcpServers: IScannedWorkspaceMcpServers | undefined;
		try {
			const content = await this.fileService.readFile(mcpResource);
			const errors: ParseError[] = [];
			scannedWorkspaceMcpServers = parse(content.value.toString(), errors, { allowTrailingComma: true, allowEmptyContent: true }) as IScannedWorkspaceMcpServers;
			if (errors.length > 0) {
				throw new Error('Failed to parse scanned MCP servers: ' + errors.map(e => `[${e.offset}, ${e.length}] ${getParseErrorMessage(e.error)}`).join(', '));
			}
		} catch (error) {
			if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				throw error;
			}
			scannedWorkspaceMcpServers = { settings: {} };
		}
		if (!scannedWorkspaceMcpServers.settings) {
			scannedWorkspaceMcpServers.settings = {};
		}
		scannedWorkspaceMcpServers.settings.mcp = scannedMcpServers;
		await this.fileService.writeFile(mcpResource, VSBuffer.fromString(JSON.stringify(scannedWorkspaceMcpServers, null, '\t')));
	}

	private fromUserMcpServers(scannedMcpServers: IScannedMcpServers): IScannedMcpServers {
		const userMcpServers: IScannedMcpServers = {
			inputs: scannedMcpServers.inputs,
			sandbox: scannedMcpServers.sandbox
		};
		const servers = Object.entries(scannedMcpServers.servers ?? {});
		if (servers.length > 0) {
			userMcpServers.servers = {};
			for (const [serverName, server] of servers) {
				userMcpServers.servers[serverName] = this.sanitizeServer(server);
			}
		}
		return userMcpServers;
	}

	private fromWorkspaceFolderMcpServers(scannedWorkspaceFolderMcpServers: IScannedMcpServers): IScannedMcpServers {
		const scannedMcpServers: IScannedMcpServers = {
			inputs: scannedWorkspaceFolderMcpServers.inputs,
			sandbox: scannedWorkspaceFolderMcpServers.sandbox
		};
		const servers = Object.entries(scannedWorkspaceFolderMcpServers.servers ?? {});
		if (servers.length > 0) {
			scannedMcpServers.servers = {};
			for (const [serverName, config] of servers) {
				const serverConfig = this.sanitizeServer(config);
				scannedMcpServers.servers[serverName] = serverConfig;
			}
		}
		return scannedMcpServers;
	}

	private sanitizeServer(serverOrConfig: IOldScannedMcpServer | Mutable<IMcpServerConfiguration>): IMcpServerConfiguration {
		let server: IMcpServerConfiguration;
		if ((<IOldScannedMcpServer>serverOrConfig).config) {
			const oldScannedMcpServer = <IOldScannedMcpServer>serverOrConfig;
			server = {
				...oldScannedMcpServer.config,
				version: oldScannedMcpServer.version,
				gallery: oldScannedMcpServer.gallery
			};
		} else {
			server = serverOrConfig as IMcpServerConfiguration;
		}

		if (server.type === undefined || (server.type !== McpServerType.REMOTE && server.type !== McpServerType.LOCAL)) {
			(<Mutable<ICommonMcpServerConfiguration>>server).type = (<IMcpStdioServerConfiguration>server).command ? McpServerType.LOCAL : McpServerType.REMOTE;
		}
		return server;
	}

	private getResourceAccessQueue(file: URI): Queue<IScannedMcpServers> {
		let resourceQueue = this.resourcesAccessQueueMap.get(file);
		if (!resourceQueue) {
			resourceQueue = new Queue<IScannedMcpServers>();
			Event.once(resourceQueue.onDrained)(() => this.resourcesAccessQueueMap.delete(file));
			this.resourcesAccessQueueMap.set(file, resourceQueue);
		}
		return resourceQueue;
	}
}

registerSingleton(IMcpResourceScannerService, McpResourceScannerService, InstantiationType.Delayed);

export function collectMcpInputIds(value: unknown, result: Set<string>): void {
	if (typeof value === 'string') {
		let offset = value.indexOf('${');
		while (offset !== -1) {
			const parsed = parseConfigurationVariable(value, offset);
			if (parsed?.replacement.name === 'input' && parsed.replacement.arg !== undefined) {
				result.add(parsed.replacement.arg);
			}
			offset = value.indexOf('${', parsed ? parsed.end + 1 : offset + 2);
		}
	} else if (Array.isArray(value)) {
		for (const item of value) {
			collectMcpInputIds(item, result);
		}
	} else if (isObject(value)) {
		for (const [key, item] of Object.entries(value)) {
			collectMcpInputIds(key, result);
			collectMcpInputIds(item, result);
		}
	}
}

/**
 * The part of {@link config} that an update to {@link previous} has to validate: the changed
 * properties plus `type`, `command` and `url`, which define the server. Unchanged properties, and
 * unchanged entries of changed `env`, `headers` and `args` values, stay as they are in the file, so
 * values that a shared format does not support, such as `cwd` in `.mcp.json`, do not block edits
 * to other properties.
 */
export function getEditedMcpServerConfiguration(previous: IMcpServerConfiguration, config: IMcpServerConfiguration): IMcpServerConfiguration {
	const changed = new Set(getChangedProperties(previous, config).map(([key]) => key));
	const edited: Mutable<IMcpServerConfiguration> = { ...config };
	for (const key of Object.keys(edited)) {
		if (key === 'type' || key === 'command' || key === 'url') {
			continue;
		}
		if (!changed.has(key)) {
			Reflect.deleteProperty(edited, key);
			continue;
		}
		const before: unknown = Reflect.get(previous, key);
		const after: unknown = Reflect.get(edited, key);
		if (Array.isArray(before) && Array.isArray(after)) {
			// Each existing item accounts for one unchanged item, so an added duplicate is still validated.
			const unmatched = [...before];
			Reflect.set(edited, key, after.filter(item => {
				const index = unmatched.findIndex(old => equals(old, item));
				if (index === -1) {
					return true;
				}
				unmatched.splice(index, 1);
				return false;
			}));
		} else if (isObject(before) && isObject(after)) {
			Reflect.set(edited, key, Object.fromEntries(Object.entries(after).filter(([name, value]) => !equals(value, Reflect.get(before, name)))));
		}
	}
	return edited;
}

/**
 * A server entry in the Copilot CLI's configuration, as {@link IMcpResourceScannerService.updateMcpServer}
 * writes it. Unlike {@link toCopilotMcpServerConfiguration}, which targets the SDK, it keeps `env`
 * values as they are instead of converting them to strings.
 */
function toCopilotGlobalMcpServerEntry(config: IMcpServerConfiguration): object {
	const entry = toCopilotMcpServerConfiguration(config);
	return config.type === McpServerType.LOCAL ? { ...entry, env: config.env } : entry;
}

/**
 * Adds explicit `type` and `transport` edits when an update changes the kind of server. The file
 * may spell a transport in ways that normalize alike, such as `"type": "sse"` or `"type": "http"`
 * with `"transport": "sse"`, so changing only the normalized properties could leave it unchanged.
 */
function withServerTypeEdits(edits: [string, unknown][], previous: IMcpServerConfiguration, config: IMcpServerConfiguration, type: unknown, transport: unknown): [string, unknown][] {
	if (getServerKind(previous) === getServerKind(config)) {
		return edits;
	}
	return [...edits.filter(([key]) => key !== 'type' && key !== 'transport'), ['type', type], ['transport', transport]];
}

function getServerKind(config: IMcpServerConfiguration): 'stdio' | 'http' | 'sse' {
	return config.type === McpServerType.LOCAL ? 'stdio' : config.transport === 'sse' ? 'sse' : 'http';
}

/** Properties whose values differ between two server configurations; removed properties map to `undefined`. */
function getChangedProperties(previous: object, next: object): [string, unknown][] {
	const before = previous as Record<string, unknown>;
	const after = next as Record<string, unknown>;
	const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
	return [...keys].filter(key => !equals(before[key], after[key])).map(key => [key, after[key]]);
}

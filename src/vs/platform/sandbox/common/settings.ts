/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { OperatingSystem } from '../../../base/common/platform.js';

export interface IAgentSandboxFileSystemSetting {
	allowRead?: string[];
	allowWrite?: string[];
	denyRead?: string[];
	denyWrite?: string[];
}

/** User-configured path permissions for the Copilot Agent Host sandbox. */
export interface IAgentSandboxUserConfiguredPaths {
	readwritePaths?: string[];
	readonlyPaths?: string[];
	deniedPaths?: string[];
}

/** Environment variable names and their credential injection destinations. */
export interface IAgentSandboxMaskedCredentials {
	envVars?: Record<string, { injectHosts: string[] }>;
}

/** Converts path separators for the sandbox's execution OS without resolving paths or patterns. */
export function normalizeSandboxFileSystemPath(path: string, os: OperatingSystem): string {
	return os === OperatingSystem.Windows ? path.replace(/\//g, '\\') : path;
}

/** Whether the Local harness can sandbox terminal commands on the execution OS. */
export function isTerminalSandboxSupported(os: OperatingSystem): boolean {
	return os !== OperatingSystem.Windows;
}

/**
 * Setting IDs for agent sandboxing.
 */
export const enum AgentSandboxSettingId {
	AgentSandboxEnabled = 'chat.agent.sandbox.enabled',
	AgentSandboxAllowNetwork = 'chat.agent.sandbox.network.allowNetwork',
	AgentSandboxAllowLocalNetwork = 'chat.agent.sandbox.network.allowLocalNetwork',
	AgentSandboxAllowUnsandboxedCommands = 'chat.agent.sandbox.allowUnsandboxedCommands',
	AgentSandboxMcpServers = 'chat.agent.sandbox.mcpServers',
	AgentSandboxLspServers = 'chat.agent.sandbox.lspServers',
	AgentSandboxAuthenticateGit = 'chat.agent.sandbox.credentials.authenticategit',
	AgentSandboxAuthenticateGh = 'chat.agent.sandbox.credentials.authenticategh',
	AgentSandboxCredentialEnvVars = 'chat.agent.sandbox.credentials.envVars',
	AgentSandboxAllowDevToolAccess = 'chat.agent.sandbox.fileSystem.allowDevToolAccess',
	AgentSandboxUserConfiguredPaths = 'chat.agent.sandbox.fileSystem.userConfiguredPaths',
	AgentSandboxRetryWithAllowNetworkRequests = 'chat.agent.sandbox.retryWithAllowNetworkRequests',
	AgentSandboxLinuxFileSystem = 'chat.agent.sandbox.fileSystem.linux',
	AgentSandboxMacFileSystem = 'chat.agent.sandbox.fileSystem.mac',
	AgentSandboxAdvancedRuntime = 'chat.agent.sandbox.advanced.runtime',
	AgentSandboxProfilesEnabled = 'chat.agent.sandbox.profiles.enabled',
	AgentSandboxRepairEnabled = 'chat.agent.sandbox.repair.enabled',
}

export const enum AgentSandboxEnabledValue {
	Off = 'off',
	On = 'on',
}

export type AgentSandboxEnabledSettingValue = AgentSandboxEnabledValue | boolean;

export function normalizeAgentSandboxEnabledValue(value: AgentSandboxEnabledSettingValue): AgentSandboxEnabledValue {
	if (value === true) {
		return AgentSandboxEnabledValue.On;
	}
	if (value === false) {
		return AgentSandboxEnabledValue.Off;
	}
	return value;
}

export function isAgentSandboxEnabledValue(value: AgentSandboxEnabledSettingValue | undefined): boolean {
	return value !== undefined && normalizeAgentSandboxEnabledValue(value) !== AgentSandboxEnabledValue.Off;
}

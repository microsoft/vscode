/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isObject } from '../../../base/common/types.js';

/**
 * Well-known keys used in the agent-host configuration value bag.
 *
 * The Agent Host Protocol's config schema is intentionally generic — agents
 * are free to advertise any property names. These constants capture the
 * names that the platform itself consumes (e.g. {@link SessionConfigKey.AutoApprove}
 * drives tool auto-approval) or that clients interpret via convention
 * (e.g. {@link SessionConfigKey.Branch}, {@link SessionConfigKey.Isolation}).
 *
 * Provider-owned platform properties use these names in an agent's
 * `resolveSessionConfig` response. Worktree properties are owned and
 * contributed by the host and are not passed to agents.
 */
export const enum SessionConfigKey {
	/** `'autoApprove'` — tool auto-approval level. */
	AutoApprove = 'autoApprove',
	/** `'permissions'` — per-tool session allow/deny lists. */
	Permissions = 'permissions',
	/** Session sandbox selection; persistence records the successfully applied value. */
	SandboxEnabled = 'sandboxEnabled',
	/** Opaque identifier of the client profile whose `sandboxBySource` entry applies to this chat. */
	SandboxSource = 'sandboxSource',
	/** `'isolation'` — host-owned `'folder'` or `'worktree'` selection. */
	Isolation = 'isolation',
	/** `'branch'` — host-owned base branch to work from. */
	Branch = 'branch',
	/** `'mode'` — agent execution mode (interactive / plan / autopilot). */
	Mode = 'mode',
	/** Native ACP mode IDs without a one-to-one mapping to VS Code execution modes. */
	AcpMode = 'acpMode',
	/** `'worktreeBranchPrefix'` — host-owned prefix for the worktree branch name. */
	WorktreeBranchPrefix = 'worktreeBranchPrefix',
	/** `'worktreeIncludeFiles'` — host-owned `.gitignore`-syntax patterns for git-ignored files copied into a new worktree. */
	WorktreeIncludeFiles = 'worktreeIncludeFiles',
	/** `'worktreeSymlinkFolders'` — host-owned `.gitignore`-syntax patterns for git-ignored folders symlinked into a new worktree. */
	WorktreeSymlinkFolders = 'worktreeSymlinkFolders',
	/**
	 * `'worktreeFolders'` — host-owned folders that worktree isolation gives a worktree of their own: `'primary'`, the
	 * session's first folder only (the default), or `'all'`, every folder in a Git repository that the session starts
	 * with, each created on the first send. Folders not in a Git repository stay in place; folders added later are shared
	 * checkouts the agent offers to isolate with `isolate_session`. Offered unless the session is known to start with
	 * fewer than two folders (a session not yet created does not know its other folders), and never shown as a picker
	 * of its own.
	 */
	WorktreeFolders = 'worktreeFolders',
	/**
	 * `'worktreeFolderBranches'` — host-owned base branches of the worktrees that `'all'` {@link WorktreeFolders} creates
	 * for the folders after the first: a record from a folder's working directory URI to the branch its worktree starts
	 * from. A folder not listed starts from its repository's default branch, as the first folder's worktree does by
	 * default. Offered with {@link WorktreeFolders}, and never shown as a picker of its own.
	 */
	WorktreeFolderBranches = 'worktreeFolderBranches',
	/** `'pullRequestUrl'` — host-owned pull request the session is created from; implies worktree isolation. */
	PullRequestUrl = 'pullRequestUrl',
	/** `'agentMerge'` — client-owned Agent Merge enablement and session overrides. */
	AgentMerge = 'agentMerge',
	/** `'agentMerge.controller'` — host-owned Agent Merge lifecycle state. */
	AgentMergeController = 'agentMerge.controller',
	/** `'agentMerge.folders'` — client-owned Agent Merge enablement and overrides per working-directory key. */
	AgentMergeFolders = 'agentMerge.folders',
	/** `'agentMerge.controller.folders'` — host-owned Agent Merge lifecycle state per working-directory key. */
	AgentMergeControllerFolders = 'agentMerge.controller.folders',
	/** `'agentMerge.injectedConfiguration'` — host-owned session-wide elevated configuration of older builds, restored on upgrade. */
	AgentMergeInjectedConfiguration = 'agentMerge.injectedConfiguration',
	/** `'agentMerge.chatInjectedConfiguration'` — host-owned elevation Agent Merge applied to each owning chat's own config, keyed by chat. */
	AgentMergeChatInjectedConfiguration = 'agentMerge.chatInjectedConfiguration',
	/** `'shellInitScripts'` — scripts a client generated for the session, sourced before built-in shell tool commands. */
	ShellInitScripts = 'shellInitScripts',
	/** `'sensitiveEditLocations'` — workspace-relative client customization locations that must always require edit confirmation. */
	SensitiveEditLocations = 'sensitiveEditLocations',
}

export type SessionSandboxEnabled = 'default' | 'on' | 'off';

/** Returns the {@link SessionConfigKey.PullRequestUrl} a session is created from, if any. */
export function getSessionPullRequestUrl(values: Readonly<Record<string, unknown>> | undefined): string | undefined {
	const value = values?.[SessionConfigKey.PullRequestUrl];
	return typeof value === 'string' ? value : undefined;
}

/**
 * The set of enum values the unified permission picker *tolerates* for the
 * {@link SessionConfigKey.AutoApprove} property when deciding whether a
 * session's schema is "well-known" (and therefore handled by the dedicated
 * permission picker rather than the generic per-property fallback).
 *
 * `default` is the required baseline level; `assisted` and `autoApprove` are
 * offered elevated levels. `autopilot` is retained for backward compatibility
 * with sessions created before it moved onto the mode axis.
 */
export const KNOWN_AUTO_APPROVE_VALUES: ReadonlySet<string> = new Set(['default', 'assisted', 'autoApprove', 'autopilot']);

/**
 * The set of enum values understood for the {@link SessionConfigKey.Mode}
 * property: the agent execution mode axis.
 */
export const KNOWN_MODE_VALUES: ReadonlySet<string> = new Set(['interactive', 'plan', 'autopilot']);

/**
 * Removes session config that is derived from live client state and must not
 * survive an Agent Host restart.
 */
export function omitTransientSessionConfigValues<T>(values: Record<string, T>): Record<string, T> {
	const result = { ...values };
	delete result[SessionConfigKey.ShellInitScripts];
	delete result[SessionConfigKey.SensitiveEditLocations];
	return result;
}

/** Persists confirmed sandbox enablement, retaining the stored selection until runtime confirmation is available. */
export function getPersistedSessionConfigValues(values: Record<string, unknown>, appliedSandboxEnabled: boolean | undefined, persistedValues?: string): Record<string, unknown> {
	const result = omitTransientSessionConfigValues(values);
	if (appliedSandboxEnabled === undefined && persistedValues !== undefined) {
		const persisted: unknown = JSON.parse(persistedValues);
		if (!isObject(persisted)) {
			throw new Error('Invalid persisted session config values');
		}
		const selection = (persisted as Record<string, unknown>)[SessionConfigKey.SandboxEnabled];
		if (selection === 'on' || selection === 'off') {
			appliedSandboxEnabled = selection === 'on';
		} else if (selection !== undefined && selection !== 'default') {
			throw new Error('Invalid persisted sandbox selection');
		}
	}
	if (appliedSandboxEnabled === undefined) {
		delete result[SessionConfigKey.SandboxEnabled];
	} else {
		result[SessionConfigKey.SandboxEnabled] = appliedSandboxEnabled ? 'on' : 'off';
	}
	return result;
}

const automationDefinitionOwnedConfigKeys = [
	SessionConfigKey.SandboxSource,
	SessionConfigKey.Permissions,
	SessionConfigKey.Isolation,
	SessionConfigKey.Branch,
	SessionConfigKey.WorktreeBranchPrefix,
	SessionConfigKey.WorktreeIncludeFiles,
	SessionConfigKey.WorktreeSymlinkFolders,
	SessionConfigKey.PullRequestUrl,
	SessionConfigKey.AgentMerge,
	SessionConfigKey.AgentMergeController,
	SessionConfigKey.AgentMergeFolders,
	SessionConfigKey.AgentMergeControllerFolders,
	SessionConfigKey.AgentMergeInjectedConfiguration,
	SessionConfigKey.AgentMergeChatInjectedConfiguration,
] as const;

/**
 * Removes values owned by a concrete session or target rather than a reusable Automation template.
 * Sandbox selection stays so a saved preference survives reopening, and managed policy can still force it on at run time.
 */
export function omitAutomationSessionTemplateConfigValues<T>(values: Record<string, T>): Record<string, T> {
	const result = omitTransientSessionConfigValues(values);
	for (const key of automationDefinitionOwnedConfigKeys) {
		delete result[key];
	}
	return result;
}

/** Retains definition-owned values while an editor-facing Automation template is written back. */
export function pickAutomationDefinitionOwnedConfigValues<T>(values: Readonly<Record<string, T>> | undefined): Record<string, T> {
	const result: Record<string, T> = {};
	if (!values) {
		return result;
	}
	for (const key of automationDefinitionOwnedConfigKeys) {
		if (Object.hasOwn(values, key)) {
			result[key] = values[key];
		}
	}
	return result;
}

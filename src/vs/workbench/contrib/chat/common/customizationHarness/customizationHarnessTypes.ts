/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * A level at which a plugin or MCP server is enabled or disabled. A narrower
 * level overrides a broader one: `session` over `workspace` over `global`.
 *
 * - `global`: every session of the harness.
 * - `workspace`: sessions in the bound session's project. The harness resolves
 *   the project from the session's working directory, which can be a worktree
 *   or a nested folder rather than the open VS Code workspace.
 * - `session`: only the bound session.
 *
 * Changing one level keeps the decisions of the other levels, except that a
 * harness may drop an override that has become equal to the value it inherits.
 * For example, an Agent Host removes a workspace decision when the global
 * decision changes to the same value, so the workspace follows later global
 * changes. Read the inventory instead of assuming that an override survives.
 */
export type CustomizationEnablementScope = 'global' | 'workspace' | 'session';

/**
 * Enablement of a plugin or MCP server, as seen from the bound session.
 */
export interface ICustomizationEnablement {
	/** Whether the item is active in the bound session after overrides, policy, and parent plugins apply. */
	readonly effective: boolean;
	readonly global: boolean;
	/** The workspace override. `null` inherits {@link global}; `undefined` when the harness has no workspace level for the item. */
	readonly workspace?: boolean | null;
	/** The session override. `null` inherits the broader levels; `undefined` when the harness has no session level for the item. */
	readonly session?: boolean | null;
	/** Localized explanation when {@link effective} differs from the user's choice, for example because a parent plugin is disabled. */
	readonly inactiveReason?: string;
	/** Localized explanation when enablement cannot be changed, for example because policy requires the item. */
	readonly lockedReason?: string;
	/** The enabled state the user's organization requires, when it manages the item's enablement. */
	readonly organizationRequiredEnabled?: boolean;
}

/**
 * A snapshot of the items a harness owns.
 */
export interface ICustomizationInventory<T> {
	/** `false` until the harness publishes its first authoritative snapshot, so consumers can show progress instead of an empty list. */
	readonly resolved: boolean;
	readonly items: readonly T[];
	/** Localized reason the latest load failed. {@link items} keeps the last known snapshot. */
	readonly error?: string;
}

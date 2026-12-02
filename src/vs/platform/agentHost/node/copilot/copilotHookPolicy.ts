/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { AgentPolicyError } from '../../common/agent.js';
import { AgentHostAllowManagedHooksOnlyPolicyConfigKey, AgentHostStrictPluginOnlyCustomizationPolicyConfigKey, platformRootSchema } from '../../common/agentHostSchema.js';
import type { IAgentConfigurationService } from '../agentConfigurationService.js';

/**
 * The hooks restriction VS Code policy requires of Copilot sessions, ordered from least to most restrictive.
 * `ChatAllowManagedHooksOnly` (organization hooks only) is stricter than `ChatStrictPluginOnlyCustomization`
 * (plugin hooks only) for hooks, so when both are set only the former is required.
 */
export const enum CopilotHookPolicyRequirement {
	None = 0,
	PluginHooksOnly = 1,
	OrganizationHooksOnly = 2,
}

/**
 * The hooks restriction that the VS Code policies mirrored to this host require. Only policy values are mirrored,
 * so a user value of the hidden settings never requires one.
 */
export function getCopilotHookPolicyRequirement(configurationService: Pick<IAgentConfigurationService, 'getRootValue'>): CopilotHookPolicyRequirement {
	if (configurationService.getRootValue(platformRootSchema, AgentHostAllowManagedHooksOnlyPolicyConfigKey) === true) {
		return CopilotHookPolicyRequirement.OrganizationHooksOnly;
	}
	if (configurationService.getRootValue(platformRootSchema, AgentHostStrictPluginOnlyCustomizationPolicyConfigKey) === true) {
		return CopilotHookPolicyRequirement.PluginHooksOnly;
	}
	return CopilotHookPolicyRequirement.None;
}

/**
 * Whether the Copilot runtime's resolved managed settings report the hooks restriction `requirement` asks for.
 *
 * The runtime composes both keys across all of its channels before reporting them, so a restriction set by any
 * channel appears here: `allowManagedHooksOnly` is `true`, and `strictPluginOnlyCustomization` is `true` when every
 * surface is locked or otherwise lists the locked surfaces (`allowManagedHooksOnly` adds `hooks`). This only compares
 * reported values; which hooks the restriction blocks stays the runtime's decision. `failClosed` is deliberately not
 * treated as confirmation: an unreachable server leaves hooks unlocked, and the session resolves policy separately.
 */
export function isCopilotHookPolicyConfirmed(requirement: CopilotHookPolicyRequirement, resolved: { readonly settings?: unknown }): boolean {
	if (requirement === CopilotHookPolicyRequirement.None) {
		return true;
	}
	const settings = resolved.settings;
	if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
		return false;
	}
	const allowManagedHooksOnly = (settings as Record<string, unknown>).allowManagedHooksOnly === true;
	if (requirement === CopilotHookPolicyRequirement.OrganizationHooksOnly) {
		return allowManagedHooksOnly;
	}
	const strict = (settings as Record<string, unknown>).strictPluginOnlyCustomization;
	return allowManagedHooksOnly || strict === true || (Array.isArray(strict) && strict.includes('hooks'));
}

/**
 * The error that refuses a Copilot session launch when VS Code policy restricts hooks and the runtime does not report
 * that it enforces the same restriction, since the runtime would otherwise run the hooks the policy blocks.
 */
export function createCopilotHookPolicyError(requirement: CopilotHookPolicyRequirement.PluginHooksOnly | CopilotHookPolicyRequirement.OrganizationHooksOnly): AgentPolicyError {
	return new AgentPolicyError(requirement === CopilotHookPolicyRequirement.OrganizationHooksOnly
		? localize('copilot.hookPolicy.organizationOnly', "Your organization only allows hooks it provides. Copilot sessions can't apply this restriction yet, so this chat can't start. Use the Local agent instead, or ask your administrator to also set `allowManagedHooksOnly` in Copilot managed settings.")
		: localize('copilot.hookPolicy.pluginOnly', "Your organization only allows hooks from plugins. Copilot sessions can't apply this restriction yet, so this chat can't start. Use the Local agent instead, or ask your administrator to also set `strictPluginOnlyCustomization` in Copilot managed settings."));
}

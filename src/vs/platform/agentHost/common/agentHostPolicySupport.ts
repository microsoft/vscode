/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * How completely Agent Host enforces an enterprise policy.
 *
 * - `enforced`: the policy governs Agent Host sessions as it governs Local sessions.
 * - `partial`: coverage is incomplete across paths or policy delivery sources.
 * - `notEnforced`: Agent Host sessions ignore the policy.
 * - `notApplicable`: the policy is outside the supported Copilot Agent Host policy scope.
 */
export type AgentHostPolicySupportStatus = 'enforced' | 'partial' | 'notEnforced' | 'notApplicable';

/** Agent Host enforcement metadata for one enterprise policy. */
export interface IAgentHostPolicySupport {
	readonly status: AgentHostPolicySupportStatus;
}

/**
 * Agent Host enforcement status for every enterprise policy in
 * `build/lib/policies/policyData.jsonc`, keyed by policy name.
 *
 * Status describes the Copilot agent on a local Agent Host, which is the
 * candidate default replacement for Local. Differences for Claude, Codex, and
 * remote hosts are noted next to the entry. Shared editor-owned controls are
 * included; `enforced` for those controls does not imply a runtime enforcement point.
 *
 * Status is conservative across delivery channels. The Copilot runtime reads
 * Copilot managed settings (GitHub organization settings, `com.github.copilot`
 * or `GitHubCopilot` native MDM, and `managed-settings.json`) itself; it does
 * not see values delivered only through VS Code policy. A policy the runtime
 * enforces only when delivered through Copilot managed settings is `partial`.
 *
 * This inventory is not a runtime enforcement certification. Source-confirmed
 * delivery gaps and runtime behavior that still needs execution evidence are
 * distinguished in the comments.
 *
 * The policy export fails for a policy without an entry here, and the build
 * tests fail when `policyData.jsonc` contains a policy without a status.
 */
export const agentHostPolicySupport: Readonly<Record<string, IAgentHostPolicySupport>> = {
	// #region Tool approval, sandbox, and network

	// Forwarded to every host as `autoApprovePolicyRestricted`; Copilot, Claude, and Codex honor it.
	ChatToolsAutoApprove: { status: 'enforced' },
	// The bridge disables bypass session-wide but does not force per-tool confirmation in other
	// approval modes. #337540
	ChatToolsEligibleForAutoApproval: { status: 'partial' },
	// The bridge requires managed approval for native shell requests. Custom terminal tools report
	// custom-tool requests instead, so their host-side approval paths still need a parity audit.
	ChatToolsTerminalEnableAutoApprove: { status: 'partial' },
	// Deprecated legacy sandbox policies are outside the Agent Host policy contract.
	// Existing setting forwarding remains, but supported enterprise enforcement uses native managed settings.
	ChatAgentSandboxEnabled: { status: 'notApplicable' },
	ChatAgentSandboxAllowNetwork: { status: 'notApplicable' },
	ChatAgentSandboxAllowUnsandboxedCommands: { status: 'notApplicable' },
	// The bridge covers denies, empty-list deny-all, and policy-owned hostname boundaries.
	// Other filter sources and custom execution paths still require parity validation. #337538, #337539
	ChatAgentNetworkFilter: { status: 'partial' },
	// Policy-owned allow-lists constrain native Domain permissions without enabling sandboxing.
	// Browser controls remain unchanged; runtime-native browser policy integration is deferred.
	ChatAgentAllowedNetworkDomains: { status: 'partial' },
	// Native Domain rules do not share the workbench filter's local-address deny equivalence;
	// matching that class in the Copilot runtime requires SDK support.
	ChatAgentDeniedNetworkDomains: { status: 'partial' },

	// #endregion

	// #region MCP

	// Workbench filtering covers MCP collections and MCP-policy-disabled extension tools, not independent runtime discovery. #328241
	ChatMCP: { status: 'partial' },
	// Workbench server starts and client-forwarded servers (including extension-contributed ones)
	// are filtered by the workbench, while runtime-discovered servers are not (VS Code-only values
	// are not reverse-forwarded to runtime discovery). Runtime-native managed-setting enforcement,
	// including host-supplied servers and built-in exemptions, still needs execution verification. #328241
	ChatAllowedMcpServers: { status: 'partial' },
	ChatDeniedMcpServers: { status: 'partial' },
	ChatAllowManagedMcpServersOnly: { status: 'partial' },
	// Governs gallery browsing and installation in the workbench.
	McpGalleryServiceUrl: { status: 'enforced' },
	// Forwarded MCP auth drops OAuth configuration and uses resource authorization servers, not
	// Local's enterprise-managed IdP lookup. This does not audit every runtime-owned auth path.
	McpEnterpriseManagedAuthIdp: { status: 'notEnforced' },

	// #endregion

	// #region Plugins, customizations, and hooks

	// Governs the workbench discovery surface; legacy marketplaces remain available.
	ChatCustomizationMarketplace: { status: 'enforced' },
	// The effective setting gates renderer operations and is mirrored to the host's Connector gate.
	ChatCopilotConnectors: { status: 'enforced' },
	// The workbench filters the plugins it synchronizes, but runtime configuration discovery and Claude's
	// native plugin scan find plugins independently. Not yet tracked.
	ChatPluginsEnabled: { status: 'partial' },
	// Policy-disabled plugins are synchronized as a global customization decision, not an immutable
	// policy floor: more specific session/workspace decisions can override it.
	ChatEnabledPlugins: { status: 'partial' },
	// Shared marketplace discovery and installation honor this setting. VS Code-only values do
	// not reach runtime-owned marketplace operations, whose enforcement needs separate verification.
	// Extra marketplaces are additive.
	ChatExtraMarketplaces: { status: 'partial' },
	// The workbench filters synchronized customizations only for the boolean form. Runtime managed settings
	// govern independent discovery, including executable Copilot extensions, but VS Code-only policy values
	// do not reach those paths and standalone instructions still lack equivalent runtime coverage.
	ChatStrictPluginOnlyCustomization: { status: 'partial' },
	// Copilot sessions leave out repository, user, plugin and custom agent hooks. Hooks that the organization's own
	// Copilot managed policy sets, or that come with plugins it requires, still run; Local stops required plugins' hooks.
	ChatHooks: { status: 'partial' },
	// Shared prompt discovery filters hooks, but VS Code-only values do not govern runtime file
	// hooks. Runtime-native enforcement and its effect on SDK callbacks remain unverified here.
	ChatAllowManagedHooksOnly: { status: 'partial' },

	// #endregion

	// #region Tools and feature gates

	// Agent Host client tools come from the language model tools service, which filters extension tools.
	ChatAgentExtensionTools: { status: 'enforced' },
	// Browser tools reach Agent Host through the same filtered client tool list.
	BrowserChatTools: { status: 'enforced' },
	// Blocks the Agents window. In the editor it only switches the chat mode; Agent Host session targets
	// remain available. Not yet tracked.
	ChatAgentMode: { status: 'partial' },
	// Disables all AI features in the workbench, including Agent Host sessions.
	ChatApprovedAccountOrganizations: { status: 'enforced' },
	ChatDefaultModel: { status: 'enforced' },
	// Provisions the workbench's gateway list, without authorizing a host or restricting other BYOK providers.
	ChatModelGateways: { status: 'enforced' },
	// New Copilot sessions in both windows seed their mode and approvals from the effective value; the runtime still applies its own managed default.
	ChatDefaultConfiguration: { status: 'enforced' },
	ChatEditorPreferCopilotHarness: { status: 'enforced' },
	ChatTemporaryDefaultToLocalHarness: { status: 'enforced' },
	ChatAgentHostGitHubEnvironments: { status: 'enforced' },
	// Policy-backed configuration gates both workbench presentation and the mirrored Agent Host root setting.
	ChatCanvases: { status: 'enforced' },
	// Mirrored into the root config of every host.
	CopilotSessionSync: { status: 'enforced' },
	// Policy-backed configuration gates the sessions list's requests and the mirrored host permission, which
	// rejects decisions requests from clients while off.
	ChatSessionsDecisionModels: { status: 'enforced' },

	// #endregion

	// #region Agent Host process configuration

	// These client policies are outside this Copilot-only inventory and are separate from the
	// host's managed-settings check for third-party harness availability.
	Claude3PIntegration: { status: 'notApplicable' },
	Codex3PIntegration: { status: 'notApplicable' },
	// Directly controls Copilot's custom-shell creation.
	ChatAgentHostCustomTerminalTool: { status: 'enforced' },
	// For the local Copilot Agent Host, explicit false clears destinations and DB activation.
	// This does not certify remote hosts or independently fetched runtime policy.
	CopilotOtelEnabled: { status: 'enforced' },
	// Managed file type plus outfile composition is enforced. Active collector configurations and
	// file type without a managed outfile remain partial because inherited OTLP protocol can win.
	CopilotOtelProtocol: { status: 'partial' },
	// Policy-priority forwarding and host consumption; remote hosts do not receive them.
	CopilotOtelEndpoint: { status: 'enforced' },
	CopilotOtelOtlpProtocol: { status: 'enforced' },
	CopilotOtelOutfile: { status: 'enforced' },
	CopilotOtelResourceAttributes: { status: 'enforced' },
	CopilotOtelServiceName: { status: 'enforced' },
	CopilotOtelCaptureContent: { status: 'enforced' },
	// Policy-priority forwarding and host identity capture/suppression are implemented (#339045).
	// Authenticated runtime account attribution still needs runtime adoption and verification;
	// direct runtime exports use their own identity controls rather than the host's filter.
	CopilotOtelCaptureIdentity: { status: 'partial' },
	// Missing from VS Code policy forwarding. Runtime-native telemetry policy does not establish
	// enforcement for the host's own telemetry pipeline; that coverage remains unverified here.
	CopilotOtelHeaders: { status: 'partial' },
	// Mirrored into the root config of every host.
	TelemetryLevel: { status: 'enforced' },

	// #endregion

	// #region Shared editor-owned controls

	// Shared voice/dictation entry points and service honor policy-backed configuration.
	AgentsVoice: { status: 'enforced' },
	DictationEnabled: { status: 'enforced' },
	DictationLLMCleanup: { status: 'enforced' },
	DictationModel: { status: 'enforced' },
	// Governs VS Code extensions, their updater and gallery, not SDK runtime extensions/plugins.
	AllowedExtensions: { status: 'enforced' },
	ExtensionsAutoUpdate: { status: 'enforced' },
	ExtensionsAutoUpdateDelay: { status: 'enforced' },
	ExtensionGalleryAuthProvider: { status: 'enforced' },
	ExtensionGalleryServiceUrl: { status: 'enforced' },
	EnableFeedback: { status: 'enforced' },
	UpdateMode: { status: 'enforced' },
	UpdateRestartWhenIdle: { status: 'enforced' },
	// Windows setup, the Linux DEB/RPM scripts, and the `copilot` command on every platform read the
	// policy themselves, so it applies to shells of every session type.
	CopilotCliCommand: { status: 'enforced' },

	// #endregion

	// #region Not implemented by Copilot Agent Host

	CopilotReviewAgent: { status: 'notApplicable' },
	CopilotReviewSelection: { status: 'notApplicable' },
	CopilotNextEditSuggestions: { status: 'notApplicable' },

	// #endregion
};

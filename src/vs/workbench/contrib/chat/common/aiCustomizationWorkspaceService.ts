/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { PromptsType } from './promptSyntax/promptTypes.js';
import { IChatPromptSlashCommand } from './promptSyntax/service/promptsService.js';

export const IAICustomizationWorkspaceService = createDecorator<IAICustomizationWorkspaceService>('aiCustomizationWorkspaceService');

/**
 * Extended storage type for AI Customization that includes built-in prompts
 * shipped with the application, alongside the core `PromptsStorage` values.
 */
export type AICustomizationSource = 'local' | 'user' | 'extension' | 'plugin' | 'builtin';

export namespace AICustomizationSources {
	export const local: AICustomizationSource = 'local';
	export const user: AICustomizationSource = 'user';
	export const extension: AICustomizationSource = 'extension';
	export const plugin: AICustomizationSource = 'plugin';
	export const builtin: AICustomizationSource = 'builtin';
	export const all: AICustomizationSource[] = [local, user, extension, plugin, builtin];
}

/**
 * Storage type discriminator for built-in customizations shipped with the application.
 */
export const BUILTIN_STORAGE = AICustomizationSources.builtin;

/**
 * Who a customization applies to. This is the primary grouping axis of the
 * management UI and is independent of {@link AICustomizationSource}, which
 * describes where an item is stored and therefore what can be done with it.
 * Who supplied an item within its scope (a plugin, extension, or organization)
 * is a separate tag.
 *
 * - `user`: the harness user's home folder (on the agent host when remote),
 *   including plugins and extensions the user installed and customizations
 *   from the user's organization.
 * - `workspace`: the working directories, including workspace-configured plugins.
 * - `application`: built into VS Code or the agent harness (shown as Built-in).
 */
export type AICustomizationScope = 'user' | 'workspace' | 'application';

export namespace AICustomizationScopes {
	export const user: AICustomizationScope = 'user';
	export const workspace: AICustomizationScope = 'workspace';
	export const application: AICustomizationScope = 'application';
	export const all: readonly AICustomizationScope[] = [user, workspace, application];

	/**
	 * Derives the scope implied by a storage source when a provider does not
	 * report one. Extensions and plugins are installed by the user; providers
	 * that know better should set the scope.
	 */
	export function fromSource(source: AICustomizationSource): AICustomizationScope {
		switch (source) {
			case AICustomizationSources.local: return workspace;
			case AICustomizationSources.user: return user;
			case AICustomizationSources.plugin: return user;
			case AICustomizationSources.extension: return user;
			case AICustomizationSources.builtin: return application;
			default: return user;
		}
	}
}

/**
 * Possible section IDs for the AI Customization Management Editor sidebar.
 */
export const AICustomizationManagementSection = {
	Marketplace: 'marketplace',
	Agents: 'agents',
	Skills: 'skills',
	Instructions: 'instructions',
	Prompts: 'prompts',
	Hooks: 'hooks',
	Automations: 'automations',
	McpServers: 'mcpServers',
	Plugins: 'plugins',
	Canvases: 'canvases',
	Models: 'models',
	Tools: 'tools',
	Extensions: 'extensions',
	HarnessSettings: 'harnessSettings',
} as const;

export type AICustomizationManagementSection = typeof AICustomizationManagementSection[keyof typeof AICustomizationManagementSection];

export interface IAICustomizationMarketplaceOpenTarget {
	readonly section: AICustomizationManagementSection;
	readonly sourceId?: string;
	readonly searchQuery?: string;
	readonly connectorName?: string;
	readonly connectorDisplayName?: string;
	/** Starts connecting the connector named by {@link connectorName}, as its Connect button does. */
	readonly connect?: boolean;
	readonly preserveFocus?: boolean;
	/** Exact registry identity for legacy MCP detail links, not a display-name search. */
	readonly mcpServer?: { readonly name: string; readonly registryUrl?: string };
}

/** Command IDs for the AI Customizations Management Editor. */
export const AICustomizationManagementCommands = {
	OpenEditor: 'aiCustomization.openManagementEditor',
	ShowPlugin: 'aiCustomizationManagement.showPlugin',
	CreateCanvas: 'aiCustomizationManagement.createCanvas',
	OpenMarketplace: 'aiCustomization.openMarketplace',
	UpgradeToConnector: 'aiCustomization.upgradeToConnector',
	CreateNewAgent: 'aiCustomization.createNewAgent',
	CreateNewSkill: 'aiCustomization.createNewSkill',
	CreateNewInstructions: 'aiCustomization.createNewInstructions',
	CreateNewPrompt: 'aiCustomization.createNewPrompt',
	GenerateDebugReport: 'aiCustomization.generateDebugReport',
	DismissMigrationHint: 'aiCustomization.dismissMigrationHint',
} as const;

/** Returns the workspace storage key for a harness-specific migration hint dismissal. */
export function getCustomizationMigrationHintDismissedStorageKey(sessionType: string): string {
	return `chat.customizationMigrationHint.dismissed.${sessionType}`;
}

/**
 * Per-type filter policy controlling which storage sources are visible
 * for a given customization type.
 */
export interface IWelcomePageFeatures {
	/** Show the "Configure Your AI" getting-started banner. */
	readonly showGettingStartedBanner: boolean;
}

export interface IAICustomizationTargetLabels {
	readonly harness?: string;
	readonly workspace?: string;
	readonly environment?: string;
}

/**
 * Provides workspace context for AI Customization views.
 */
export interface IAICustomizationWorkspaceService {
	readonly _serviceBrand: undefined;

	/**
	 * Observable that fires when the active project root changes.
	 */
	readonly activeProjectRoot: IObservable<URI | undefined>;

	/**
	 * Display label for the active project.
	 */
	readonly activeProjectLabel: IObservable<string | undefined>;

	/**
	 * Display labels for the active customization target.
	 */
	readonly activeTargetLabels?: IObservable<IAICustomizationTargetLabels>;

	/**
	 * Targets customization management at a specific session or chat resource.
	 * Pass `undefined` to follow the window's focused session, new-session composer, or workspace.
	 */
	setActiveSessionResource?(resource: URI | undefined): void;

	/** Returns false after explaining why management has no bound target. An explicit resource must resolve to its own session. */
	ensureCustomizationTarget?(resource?: URI): boolean;

	/**
	 * Returns the current active project root, if any.
	 */
	getActiveProjectRoot(): URI | undefined;

	/**
	 * The sections to show in the AI Customization Management Editor sidebar.
	 */
	readonly managementSections: readonly AICustomizationManagementSection[];

	/**
	 * Whether this is a sessions window (vs core VS Code).
	 */
	readonly isSessionsWindow: boolean;

	/**
	 * Controls which features are displayed on the welcome page.
	 */
	readonly welcomePageFeatures: IWelcomePageFeatures;

	/**
	 * Commits files in the active project.
	 *
	 * @returns `false` when a commit failed (the failure has already been reported to
	 * the user) so callers can keep the change pending, otherwise `true`, including
	 * when there was nothing to commit.
	 */
	commitFiles(projectRoot: URI, fileUris: URI[]): Promise<boolean>;

	/**
	 * Commits the deletion of resources that have already been removed from disk.
	 * The URIs may point to individual files or to directories (for example, when
	 * deleting a skill, the entire customization folder is removed). Implementations
	 * should ensure that directory deletions are handled recursively as needed.
	 * In sessions this stages and commits the removal in the relevant repositories.
	 *
	 * @returns `false` when a commit failed (the failure has already been reported to
	 * the user), otherwise `true`, including when there was nothing to commit.
	 */
	deleteFiles(projectRoot: URI, fileUris: URI[]): Promise<boolean>;

	/**
	 * Launches the AI-guided creation flow for the given customization type,
	 * optionally scoped to a workspace folder.
	 */
	generateCustomization(type: PromptsType, workspaceFolder?: URI): Promise<void>;

	/**
	 * Whether a transient project root override is currently active.
	 */
	readonly hasOverrideProjectRoot: IObservable<boolean>;

	/**
	 * Sets a transient override for the active project root.
	 * While set, `activeProjectRoot` returns this value instead of the
	 * session- or workspace-derived root. Call `clearOverrideProjectRoot()` to revert.
	 */
	setOverrideProjectRoot(root: URI): void;

	/**
	 * Clears the transient project root override, reverting to the
	 * session-derived (or workspace-derived) root.
	 */
	clearOverrideProjectRoot(): void;

	/**
	 * Returns prompt/skill slash commands filtered through the workspace
	 * service's storage source policy, ensuring the results match the
	 * customizations visible in the AI Customization views.
	 */
	getFilteredPromptSlashCommands(token: CancellationToken): Promise<readonly IChatPromptSlashCommand[]>;

	/**
	 * Returns a map of built-in skill names that have direct UI integrations
	 * (toolbar buttons, menu items, etc.) to a tooltip describing the
	 * integration. Used to display a 'UI Integration' badge in the
	 * customizations editor, especially important when users override a
	 * built-in skill that drives a UI surface.
	 */
	getSkillUIIntegrations(): ReadonlyMap<string, string>;
}

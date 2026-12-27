/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { IObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputButton, IQuickTreeItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { ConfirmedReason } from '../chatService/chatService.js';
import { IExternalReadTarget, IToolData, ToolDataSource } from './languageModelToolsService.js';

/**
 * Computes a stable, bounded key for a tool+parameters combination
 * using SHA-256 via SubtleCrypto. The resulting hex digest ensures
 * raw parameter values are never leaked into storage.
 */
export async function computeCombinationKey(toolId: string, parameters: unknown): Promise<string> {
	const input = toolId + ':' + JSON.stringify(parameters);
	const encoded = new TextEncoder().encode(input);
	const buffer = await crypto.subtle.digest('SHA-256', encoded);
	const hashHex = Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, '0')).join('');
	return toolId + ':combination:' + hashHex;
}

export interface ILanguageModelToolConfirmationActions {
	/** Label for the action */
	label: string;
	/** Action detail (e.g. tooltip) */
	detail?: string;
	/** Show a separator before this action */
	divider?: boolean;
	/** The scope of this action, if applicable */
	scope?: 'session' | 'workspace' | 'profile';
	/** Selects this action. Resolves true if the action should be confirmed after selection */
	select(): Promise<boolean>;
}

export interface ILanguageModelToolConfirmationRef {
	toolId: string;
	source: ToolDataSource;
	parameters: unknown;
	externalReadTarget?: IExternalReadTarget;
	chatSessionResource?: URI;
	/**
	 * The working directory URI for the session, if set.
	 * Used by confirmation contributions to check if a path is within
	 * the session's working directory (agents window).
	 */
	workingDirectory?: URI;
	/** When set, the confirmation service will offer combination-level approval actions */
	combination?: {
		/** Human-readable label for the approval option */
		label: string;
		/** Precomputed SHA-256 key for the combination */
		key: string;
		/** String representation of the arguments for this combination */
		arguments?: string;
	};
}

export interface ILanguageModelToolConfirmationActionProducer {
	getPreConfirmAction(ref: ILanguageModelToolConfirmationRef): ConfirmedReason | undefined;
	getPostConfirmAction(ref: ILanguageModelToolConfirmationRef): ConfirmedReason | undefined;

	/** Gets the selectable actions to take to memorize confirmation changes */
	getPreConfirmActions(ref: ILanguageModelToolConfirmationRef): ILanguageModelToolConfirmationActions[];
	getPostConfirmActions(ref: ILanguageModelToolConfirmationRef): ILanguageModelToolConfirmationActions[];
}

export interface ILanguageModelToolConfirmationContributionQuickTreeItem extends IQuickTreeItem {
	onDidTriggerItemButton?(button: IQuickInputButton): void | Promise<void>;
	onDidChangeChecked?(checked: boolean): void | Promise<void>;
	onDidOpen?(): void | Promise<void>;
	/** Leaves the picker closed after {@link onDidOpen} instead of reopening it, e.g. when opening another editor. */
	closesPicker?: boolean;
}

/**
 * Type that can be registered to provide more specific confirmation
 * actions for a specific tool.
 */
export type ILanguageModelToolConfirmationContribution = Partial<ILanguageModelToolConfirmationActionProducer> & {
	/**
	 * Gets items to be shown in the `manageConfirmationPreferences` quick tree.
	 * These are added under the tool's category; unchecked items remain visible until the picker closes so they can be rechecked.
	 */
	getManageActions?(): ILanguageModelToolConfirmationContributionQuickTreeItem[];

	/**
	 * Defaults to true. If false, the "Always Allow" options will not be shown
	 * and _only_ your custom manage actions will be shown.
	 */
	canUseDefaultApprovals?: boolean;

	/**
	 * Reset all confirmation settings for this tool.
	 */
	reset?(): void;
};

/** Backs MCP pre-execution approvals with an external store, such as an agent host's permission rules, instead of the stored approvals. */
export interface IToolPreApprovalStore {
	/** Placeholder shown in the manage quick tree. */
	readonly placeholder: string;
	/** MCP servers to show even when their tools are unavailable. */
	readonly servers?: readonly { readonly id: string; readonly label: string }[];
	/** MCP tools discovered after the manage quick tree opens. */
	readonly discoveredTools?: IObservable<readonly IToolData[]>;
	/** Whether tool discovery is running, shown as a busy state in the manage quick tree. */
	readonly isDiscovering?: IObservable<boolean>;
	isServerApproved(serverId: string): boolean;
	setServerApproved(serverId: string, approved: boolean): void;
	isToolApproved(tool: IToolData): boolean;
	setToolApproved(tool: IToolData, approved: boolean): void;
}

/**
 * Handles language model tool confirmation.
 *
 * - By default, all tools can have their confirmation preferences saved within
 *   a session, workspace, or globally.
 * - Tools with ToolDataSource from an extension or MCP can have that entire
 *   source's preference saved within a session, workspace, or globally.
 * - Contributable confirmations may also be registered for specific behaviors.
 *
 * Note: this interface MUST NOT depend in the ILanguageModelToolsService.
 * The ILanguageModelToolsService depends on this service instead in order to
 * call getPreConfirmAction/getPostConfirmAction.
 */
export interface ILanguageModelToolsConfirmationService extends ILanguageModelToolConfirmationActionProducer {
	readonly _serviceBrand: undefined;

	/** Opens an IQuickTree to let the user manage their preferences.  */
	manageConfirmationPreferences(tools: readonly IToolData[], options?: { defaultScope?: 'workspace' | 'profile' | 'session'; focusToolId?: string; preApprovalStore?: IToolPreApprovalStore }): void;

	/**
	 * Registers a contribution that provides more specific confirmation logic
	 * for a tool, in addition to the default confirmation handling.
	 */
	registerConfirmationContribution(toolName: string, contribution: ILanguageModelToolConfirmationContribution): IDisposable;

	/**
	 * Returns true if the tool has confirmation that can be managed, either
	 * because it has {@link IToolData.canRequestPreApproval} or
	 * {@link IToolData.canRequestPostApproval} set, because a
	 * {@link ILanguageModelToolConfirmationContribution} is registered for it,
	 * or because it has stored auto-confirmation settings.
	 */
	toolCanManageConfirmation(tool: IToolData): boolean;

	/** Resets all tool and server confirmation preferences */
	resetToolAutoConfirmation(): void;
}

export const ILanguageModelToolsConfirmationService = createDecorator<ILanguageModelToolsConfirmationService>('ILanguageModelToolsConfirmationService');

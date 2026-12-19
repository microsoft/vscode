/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { matchesSomeScheme, Schemas } from '../../../../../../base/common/network.js';
import { equals } from '../../../../../../base/common/objects.js';
import { normalizePath } from '../../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { ConfigurationTarget, IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { IQuickInputButton, IQuickInputService, IQuickTreeItem } from '../../../../../../platform/quickinput/common/quickInput.js';
import { extractUrlPatterns, getPatternLabel, isNonWebUrlPattern, isUrlApproved, IUrlApprovalSettings } from '../../../../../../platform/url/common/urlApprovalPatterns.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IPreferencesService } from '../../../../../services/preferences/common/preferences.js';
import { ConfirmedReason, ToolConfirmKind } from '../../chatService/chatService.js';
import { ChatConfiguration } from '../../constants.js';
import { WorkingDirectory } from '../../workingDirectory.js';
import {
	ILanguageModelToolConfirmationActions,
	ILanguageModelToolConfirmationContribution,
	ILanguageModelToolConfirmationContributionQuickTreeItem,
	ILanguageModelToolConfirmationRef
} from '../languageModelToolsConfirmationService.js';

const trashButton: IQuickInputButton = {
	iconClass: ThemeIcon.asClassName(Codicon.trash),
	tooltip: localize('delete', "Delete")
};

export class ChatUrlFetchingConfirmationContribution implements ILanguageModelToolConfirmationContribution {
	readonly canUseDefaultApprovals = false;

	constructor(
		private readonly _getURLS: (parameters: unknown) => string[] | undefined,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@IPreferencesService private readonly _preferencesService: IPreferencesService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService
	) { }

	getPreConfirmAction(ref: ILanguageModelToolConfirmationRef): ConfirmedReason | undefined {
		return this._checkApproval(ref, true);
	}

	getPostConfirmAction(ref: ILanguageModelToolConfirmationRef): ConfirmedReason | undefined {
		return this._checkApproval(ref, false);
	}

	private _checkApproval(ref: ILanguageModelToolConfirmationRef, checkRequest: boolean): ConfirmedReason | undefined {
		const urls = this._getURLS(ref.parameters);
		if (!urls || urls.length === 0) {
			return undefined;
		}

		const approvedUrls = this._getApprovedUrls();
		const workingDir = new WorkingDirectory(this._workspaceContextService, ref.workingDirectory);
		let hasUrlApproval = false;

		const allApproved = urls.every(url => {
			try {
				const uri = URI.parse(url);
				if (!matchesSomeScheme(uri, Schemas.http, Schemas.https)) {
					return !!workingDir.getFolder(normalizePath(uri));
				}
				hasUrlApproval = true;
				return isUrlApproved(uri, approvedUrls, checkRequest);
			} catch {
				return false;
			}
		});

		if (allApproved && hasUrlApproval) {
			return {
				type: ToolConfirmKind.Setting,
				id: ChatConfiguration.AutoApprovedUrls
			};
		}

		return undefined;
	}

	getPreConfirmActions(ref: ILanguageModelToolConfirmationRef): ILanguageModelToolConfirmationActions[] {
		return this._getConfirmActions(ref, true);
	}

	getPostConfirmActions(ref: ILanguageModelToolConfirmationRef): ILanguageModelToolConfirmationActions[] {
		return this._getConfirmActions(ref, false);
	}

	private _getConfirmActions(ref: ILanguageModelToolConfirmationRef, forRequest: boolean): ILanguageModelToolConfirmationActions[] {
		const urls = this._getURLS(ref.parameters);
		if (!urls || urls.length === 0) {
			return [];
		}

		//remove query strings
		const urlsWithoutQuery = urls.map(u => u.split('?')[0]);

		// Get unique URLs (may have duplicates)
		const uniqueUrls = Array.from(new Set(urlsWithoutQuery)).map(u => URI.parse(u));
		const workingDir = new WorkingDirectory(this._workspaceContextService, ref.workingDirectory);
		if (uniqueUrls.some(uri => !matchesSomeScheme(uri, Schemas.http, Schemas.https) && !workingDir.getFolder(normalizePath(uri)))) {
			return [];
		}
		const approvableUrls = uniqueUrls.filter(uri => matchesSomeScheme(uri, Schemas.http, Schemas.https));
		if (approvableUrls.length === 0) {
			return [];
		}

		// For each URL, get its patterns
		const urlPatterns = new ResourceMap<string[]>(approvableUrls.map(u => [u, extractUrlPatterns(u)] as const));
		const actions: ILanguageModelToolConfirmationActions[] = [];

		// If only one URL, show quick actions for specific patterns
		if (urlPatterns.size === 1) {
			const uri = approvableUrls[0];
			const patterns = urlPatterns.get(uri)!;

			// Show top 2 most relevant patterns as quick actions
			const topPatterns = patterns.slice(0, 2);
			for (const pattern of topPatterns) {
				const patternLabel = getPatternLabel(uri, pattern);
				actions.push({
					label: forRequest
						? localize('approveRequestTo', "Allow requests to {0}", patternLabel)
						: localize('approveResponseFrom', "Allow responses from {0}", patternLabel),
					select: async () => {
						await this._approvePattern(pattern, forRequest, !forRequest);
						return true;
					}
				});
			}

			// "More options" action
			actions.push({
				label: localize('moreOptions', "Allow requests to..."),
				select: async () => {
					const result = await this._showMoreOptions(ref, [{ uri, patterns }], forRequest);
					return result;
				}
			});
		} else {
			// Multiple URLs - show "More options" only
			actions.push({
				label: localize('moreOptionsMultiple', "Configure URL Approvals..."),
				select: async () => {
					await this._showMoreOptions(ref, [...urlPatterns].map(([uri, patterns]) => ({ uri, patterns })), forRequest);
					return true;
				}
			});
		}

		return actions;
	}

	private async _showMoreOptions(ref: ILanguageModelToolConfirmationRef, urls: { uri: URI; patterns: string[] }[], forRequest: boolean): Promise<boolean> {
		interface IPatternTreeItem extends IQuickTreeItem {
			pattern: string;
			approvalType?: 'request' | 'response';
			children?: IPatternTreeItem[];
		}

		return new Promise<boolean>((resolve) => {
			const disposables = new DisposableStore();
			const quickTree = disposables.add(this._quickInputService.createQuickTree<IPatternTreeItem>());
			quickTree.ignoreFocusOut = true;
			quickTree.sortByLabel = false;
			quickTree.placeholder = localize('selectApproval', "Select URL pattern to approve");

			const treeItems: IPatternTreeItem[] = [];
			const approvedUrls = this._getApprovedUrls();
			const dedupedPatterns = new Set<string>();

			for (const { uri, patterns } of urls) {
				for (const pattern of patterns.slice().sort((a, b) => b.length - a.length)) {
					if (dedupedPatterns.has(pattern)) {
						continue;
					}
					dedupedPatterns.add(pattern);
					const settings = approvedUrls[pattern];
					const requestChecked = typeof settings === 'boolean' ? settings : (settings?.approveRequest ?? false);
					const responseChecked = typeof settings === 'boolean' ? settings : (settings?.approveResponse ?? false);

					treeItems.push({
						label: getPatternLabel(uri, pattern),
						pattern,
						checked: requestChecked && responseChecked ? true : (!requestChecked && !responseChecked ? false : 'mixed'),
						collapsed: true,
						children: [
							{
								label: localize('allowRequestsCheckbox', "Make requests without confirmation"),
								pattern,
								approvalType: 'request',
								checked: requestChecked
							},
							{
								label: localize('allowResponsesCheckbox', "Allow responses without confirmation"),
								pattern,
								approvalType: 'response',
								checked: responseChecked
							}
						],
					});
				}
			}

			quickTree.setItemTree(treeItems);

			const updateApprovals = () => {
				const current = { ...this._getApprovedUrls() };
				for (const item of quickTree.itemTree) {
					// root-level items

					const allowPre = item.children?.find(c => c.approvalType === 'request')?.checked;
					const allowPost = item.children?.find(c => c.approvalType === 'response')?.checked;

					if (allowPost && allowPre) {
						current[item.pattern] = true;
					} else if (!allowPost && !allowPre) {
						delete current[item.pattern];
					} else {
						current[item.pattern] = {
							approveRequest: !!allowPre || undefined,
							approveResponse: !!allowPost || undefined,
						};
					}
				}

				return this._writeEffectiveApprovals(current);
			};

			disposables.add(quickTree.onDidAccept(async () => {
				quickTree.busy = true;
				await updateApprovals();
				resolve(!!this._checkApproval(ref, forRequest));
				quickTree.hide();
			}));

			disposables.add(quickTree.onDidHide(() => {
				updateApprovals();
				disposables.dispose();
				resolve(false);
			}));

			quickTree.show();
		});
	}

	private async _approvePattern(pattern: string, approveRequest: boolean, approveResponse: boolean): Promise<void> {
		const approvedUrls = { ...this._getApprovedUrls() };

		// Merge with existing settings for this pattern
		const existingSettings = approvedUrls[pattern];
		let existingRequest = false;
		let existingResponse = false;
		if (typeof existingSettings === 'boolean') {
			existingRequest = existingSettings;
			existingResponse = existingSettings;
		} else if (existingSettings) {
			existingRequest = existingSettings.approveRequest ?? false;
			existingResponse = existingSettings.approveResponse ?? false;
		}

		const mergedRequest = approveRequest || existingRequest;
		const mergedResponse = approveResponse || existingResponse;

		// Create the approval settings
		let value: boolean | IUrlApprovalSettings;
		if (mergedRequest === mergedResponse) {
			value = mergedRequest;
		} else {
			value = { approveRequest: mergedRequest, approveResponse: mergedResponse };
		}

		approvedUrls[pattern] = value;

		await this._writeEffectiveApprovals(approvedUrls);
	}

	getManageActions(): ILanguageModelToolConfirmationContributionQuickTreeItem[] {
		const approvedUrls = { ...this._getApprovedUrls() };
		const items: ILanguageModelToolConfirmationContributionQuickTreeItem[] = [];

		for (const [pattern, settings] of Object.entries(approvedUrls)) {
			const label = pattern;
			const isNonWebPattern = isNonWebUrlPattern(pattern);
			let description: string;

			if (isNonWebPattern) {
				description = localize('nonWebUrlApprovalUnavailable', "Non-HTTP(S) URL rules in this setting are ignored");
			} else if (typeof settings === 'boolean') {
				description = settings
					? localize('approveAll', "Approve all")
					: localize('denyAll', "Deny all");
			} else {
				const parts: string[] = [];
				if (settings.approveRequest) {
					parts.push(localize('requests', "requests"));
				}
				if (settings.approveResponse) {
					parts.push(localize('responses', "responses"));
				}
				description = parts.length > 0
					? localize('approves', "Approves {0}", parts.join(', '))
					: localize('noApprovals', "No approvals");
			}

			const item: ILanguageModelToolConfirmationContributionQuickTreeItem = {
				id: `url/${pattern}`,
				label,
				description,
				ariaLabel: isNonWebPattern ? localize('nonWebUrlApprovalUnavailable.aria', "{0}. Non-HTTP(S) URL rules in this setting are ignored", pattern) : undefined,
				buttons: [trashButton],
				// The checkbox controls fetching without asking; response approval is kept as is.
				checked: isNonWebPattern ? false : getUrlApproval(settings).request,
				pickable: isNonWebPattern ? false : undefined,
				onDidChangeChecked: checked => this._updateApprovals((approvals, target) => {
					const defaultSettings = this._getDefaultApprovedUrls()[pattern];
					const next = { request: checked, response: getUrlApproval(this._getApprovedUrls()[pattern] ?? settings).response };
					const matchesDefault = target === ConfigurationTarget.USER && (defaultSettings !== undefined
						? getUrlApproval(defaultSettings).request === next.request && getUrlApproval(defaultSettings).response === next.response
						: !next.request && !next.response);
					if (matchesDefault) {
						delete approvals[pattern];
					} else {
						approvals[pattern] = next.request === next.response ? next.request : { approveRequest: next.request, approveResponse: next.response };
					}
				}, pattern),
				onDidTriggerItemButton: button => {
					if (button !== trashButton) {
						return;
					}
					return this._updateApprovals(approvals => {
						if (this._getDefaultApprovedUrls()[pattern] !== undefined) {
							// Default patterns cannot be deleted, so override them instead.
							approvals[pattern] = false;
						} else {
							delete approvals[pattern];
						}
					}, pattern);
				}
			};

			items.push(item);
		}

		items.push({
			pickable: false,
			label: localize('addUrlPattern', "Add URL Pattern..."),
			onDidOpen: async () => {
				const pattern = (await this._quickInputService.input({
					prompt: localize('addUrlPatternPrompt', "Enter a domain or URL pattern to fetch without approval, e.g. example.com or https://example.com/docs/*"),
					validateInput: async value => !value.trim()
						? localize('urlPatternRequired', "Enter a domain or URL pattern.")
						: isNonWebUrlPattern(value.trim()) ? localize('nonWebUrlPatternNotAllowed', "Only HTTP(S) URL patterns can be approved by this setting.") : undefined
				}))?.trim();
				if (!pattern) {
					return;
				}
				await this._updateUserApprovals(approvals => {
					const existing = approvals[pattern] ?? this._getDefaultApprovedUrls()[pattern];
					approvals[pattern] = {
						approveRequest: true,
						approveResponse: typeof existing === 'boolean' ? existing : existing?.approveResponse === true
					};
				});
			}
		});

		items.push({
			pickable: false,
			label: localize('moreOptionsManage', "More Options..."),
			description: localize('openSettings', "Open settings"),
			closesPicker: true,
			onDidOpen: () => {
				this._preferencesService.openUserSettings({ query: ChatConfiguration.AutoApprovedUrls });
			}
		});

		return items;
	}

	async reset(): Promise<void> {
		await this._writeEffectiveApprovals({});
	}

	private _getApprovedUrls(): Readonly<Record<string, boolean | IUrlApprovalSettings>> {
		return this._configurationService.getValue<Record<string, boolean | IUrlApprovalSettings>>(
			ChatConfiguration.AutoApprovedUrls
		) || {};
	}

	private _getDefaultApprovedUrls(): Readonly<Record<string, boolean | IUrlApprovalSettings>> {
		return this._configurationService.inspect<Record<string, boolean | IUrlApprovalSettings>>(ChatConfiguration.AutoApprovedUrls).defaultValue ?? {};
	}

	/** Edits only the user value, so default patterns are not copied into user settings. */
	private _updateUserApprovals(update: (approvals: Record<string, boolean | IUrlApprovalSettings>) => void): Promise<void> {
		return this._updateApprovals(update);
	}

	/**
	 * Workspace values that Workspace Trust filters out must not attract writes: they would land in an
	 * ignored file while the user's effective approvals stay unchanged.
	 */
	private _inspectEffectiveApprovals(): IConfigurationValue<Readonly<Record<string, boolean | IUrlApprovalSettings>>> {
		return this._configurationService.inspect<Record<string, boolean | IUrlApprovalSettings>>(ChatConfiguration.AutoApprovedUrls, { includeFilteredWorkspaceSettings: false });
	}

	/**
	 * Writes a whole effective value as an untargeted update would: nothing when it is unchanged, otherwise to its
	 * most specific effective layer, removing a local user value that equals the default.
	 */
	private async _writeEffectiveApprovals(approvals: Record<string, boolean | IUrlApprovalSettings>): Promise<void> {
		const inspected = this._inspectEffectiveApprovals();
		if (equals(approvals, inspected.value)) {
			return;
		}
		const target = inspected.workspaceFolderValue !== undefined ? ConfigurationTarget.WORKSPACE_FOLDER
			: inspected.workspaceValue !== undefined ? ConfigurationTarget.WORKSPACE
				: inspected.userRemoteValue !== undefined ? ConfigurationTarget.USER_REMOTE
					: inspected.userLocalValue !== undefined ? ConfigurationTarget.USER_LOCAL
						: inspected.applicationValue !== undefined ? ConfigurationTarget.APPLICATION
							: ConfigurationTarget.USER;
		const removesDefault = (target === ConfigurationTarget.USER || target === ConfigurationTarget.USER_LOCAL) && equals(approvals, inspected.defaultValue);
		const value = removesDefault ? undefined : approvals;
		await this._configurationService.updateValue(ChatConfiguration.AutoApprovedUrls, value, target);
	}

	private _updateApprovals(update: (approvals: Record<string, boolean | IUrlApprovalSettings>, target: ConfigurationTarget) => void, pattern?: string): Promise<void> {
		const inspected = this._inspectEffectiveApprovals();
		let target = ConfigurationTarget.USER;
		let value = inspected.userValue;
		if (pattern !== undefined && inspected.workspaceFolderValue?.[pattern] !== undefined) {
			target = ConfigurationTarget.WORKSPACE_FOLDER;
			value = inspected.workspaceFolderValue;
		} else if (pattern !== undefined && inspected.workspaceValue?.[pattern] !== undefined) {
			target = ConfigurationTarget.WORKSPACE;
			value = inspected.workspaceValue;
		}
		const approvals = { ...value };
		update(approvals, target);
		return this._configurationService.updateValue(ChatConfiguration.AutoApprovedUrls, approvals, target);
	}
}

function getUrlApproval(settings: boolean | IUrlApprovalSettings): { readonly request: boolean; readonly response: boolean } {
	return typeof settings === 'boolean'
		? { request: settings, response: settings }
		: { request: !!settings.approveRequest, response: !!settings.approveResponse };
}

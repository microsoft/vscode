/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { getErrorMessage, isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { autorun, constObservable, derived, IObservable, keepObserved } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { IQuickInputButton, IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { AICustomizationManagementCommands, AICustomizationManagementSection } from '../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessService } from '../../common/customizationHarnessService.js';
import { ICustomizationInventory } from '../../common/customizationHarness/customizationHarnessTypes.js';
import { ICustomizationMarketplace, ICustomizationMarketplaceOperations } from '../../common/customizationHarness/customizationMarketplaceOperations.js';
import { ICustomizationPluginOperations } from '../../common/customizationHarness/customizationPluginOperations.js';
import { normalizeMarketplaceSource } from '../../common/plugins/marketplaceReference.js';
import { parseMarketplaceReference } from '../../common/plugins/pluginMarketplaceService.js';
import { getPluginInstallUnavailableMessage, waitForInstalledPlugin, whenMarketplacesListed } from '../aiCustomization/customizationHarnessPlugins.js';
import { InstalledAgentPluginsViewId } from '../chat.js';
import { CHAT_CATEGORY } from './chatActions.js';

export class ManagePluginsAction extends Action2 {
	static readonly ID = 'workbench.action.chat.managePlugins';

	constructor() {
		super({
			id: ManagePluginsAction.ID,
			title: localize2('plugins', 'Plugins'),
			category: CHAT_CATEGORY,
			precondition: ChatContextKeys.enabled,
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(ICommandService).executeCommand(AICustomizationManagementCommands.OpenEditor, AICustomizationManagementSection.Plugins);
	}
}

interface IInstallFromSourceActionOptions {
	/** When `true`, do not reveal the installed plugin in Chat Customizations after install. */
	readonly skipReveal?: boolean;
}

/** How long to wait for the harness to list a plugin installed from source before revealing it. */
const INSTALLED_PLUGIN_REVEAL_TIMEOUT = 10_000;

/**
 * The message shown when the active session's harness doesn't manage plugin marketplaces.
 */
export function getPluginMarketplacesUnavailableMessage(): string {
	return localize('pluginMarketplacesUnavailable', "Plugin marketplaces aren't available for this session's agent.");
}

export class InstallFromSourceAction extends Action2 {
	static readonly ID = 'workbench.action.chat.installPluginFromSource';

	constructor() {
		super({
			id: InstallFromSourceAction.ID,
			title: localize2('installPluginFromSource', 'Install Plugin from Source'),
			category: CHAT_CATEGORY,
			icon: Codicon.add,
			precondition: ChatContextKeys.enabled,
			f1: true,
			menu: [{
				id: MenuId.ViewTitle,
				when: ContextKeyExpr.and(
					ContextKeyExpr.equals('view', InstalledAgentPluginsViewId),
					ChatContextKeys.Setup.hidden.negate(),
					ChatContextKeys.Setup.disabledInWorkspace.negate(),
				),
				group: 'navigation',
				order: 1,
			}],
		});
	}

	async run(accessor: ServicesAccessor, options?: IInstallFromSourceActionOptions): Promise<boolean> {
		const quickInputService = accessor.get(IQuickInputService);
		const commandService = accessor.get(ICommandService);
		const fileDialogService = accessor.get(IFileDialogService);
		const customizationHarnessService = accessor.get(ICustomizationHarnessService);
		const notificationService = accessor.get(INotificationService);
		const progressService = accessor.get(IProgressService);

		const store = new DisposableStore();
		// Holds the active session's harness operations while the input is open.
		const pluginOperations = derived(reader => customizationHarnessService.activeOperations.read(reader)?.plugins.read(reader));
		store.add(keepObserved(pluginOperations));
		if (!pluginOperations.get()) {
			store.dispose();
			notificationService.error(getPluginInstallUnavailableMessage());
			return false;
		}
		const inputBox = store.add(quickInputService.createInputBox());
		store.add(autorun(reader => {
			const sessionResource = customizationHarnessService.activeSessionResource.read(reader);
			const harness = customizationHarnessService.getDescriptorForSession(sessionResource);
			inputBox.title = harness
				? localize('installPluginFromSourceForHarness', "Install Plugin from Source ({0})", harness.label)
				: localize('installPluginFromSourceTitle', "Install Plugin from Source");
		}));
		const pickFolderButton: IQuickInputButton = {
			iconClass: ThemeIcon.asClassName(Codicon.folder),
			tooltip: localize('pickPluginFolder', "Pick Folder"),
		};
		inputBox.placeholder = localize('pluginSourcePlaceholder', "owner/repo, git URL, or local folder path");
		inputBox.prompt = localize('pluginSourcePrompt', "Enter a GitHub repository, git URL, or local folder path to install a plugin from");
		inputBox.buttons = [pickFolderButton];
		inputBox.ignoreFocusOut = true;
		inputBox.show();

		let installing = false;
		let installed = false;
		const submit = async () => {
			const source = inputBox.value.trim();
			if (!source) {
				return;
			}

			const sessionResource = customizationHarnessService.activeSessionResource.get();
			const operations = pluginOperations.get();
			if (!operations) {
				notificationService.error(getPluginInstallUnavailableMessage());
				return;
			}

			// Quick format validation keeps the input box open for correction.
			const validationError = operations.validateSource?.(source);
			if (validationError) {
				inputBox.validationMessage = validationError;
				return;
			}

			// Show busy state and prevent concurrent installs.
			inputBox.busy = true;
			inputBox.enabled = false;
			installing = true;
			try {
				// Hide the input box so it doesn't conflict with trust/progress dialogs.
				inputBox.hide();

				const pluginId = await progressService.withProgress({
					location: ProgressLocation.Notification,
					title: localize('installingPluginFromSource', "Installing plugin from source..."),
					cancellable: false,
				}, () => operations.install({ kind: 'source', source }, CancellationToken.None));
				installed = true;
				try {
					if (!options?.skipReveal) {
						const revealUri = pluginId !== undefined ? await getInstalledPluginContentUri(operations, pluginId, store) : undefined;
						await commandService.executeCommand(AICustomizationManagementCommands.OpenEditor, {
							section: AICustomizationManagementSection.Plugins,
							sessionResource,
							revealUri,
						});
					}
				} catch (error) {
					notificationService.error(error instanceof Error ? error : String(error));
				} finally {
					store.dispose();
				}
			} catch (e) {
				// The harness rejects with a cancellation error when the user declines a confirmation.
				if (!isCancellationError(e)) {
					notificationService.error(localize('installFromSourceFailed', "Failed to install plugin: {0}", getErrorMessage(e)));
				}
				inputBox.show();
			} finally {
				installing = false;
				if (!store.isDisposed) {
					inputBox.busy = false;
					inputBox.enabled = true;
				}
			}
		};
		store.add(inputBox.onDidChangeValue(() => {
			inputBox.validationMessage = undefined;
		}));
		store.add(inputBox.onDidTriggerButton(async button => {
			if (button !== pickFolderButton || installing) {
				return;
			}

			const folder = (await fileDialogService.showOpenDialog({
				title: localize('pickPluginFolderTitle', "Select Plugin Folder"),
				openLabel: localize('selectPluginFolder', "Select Folder"),
				canSelectFiles: false,
				canSelectFolders: true,
				canSelectMany: false,
				availableFileSystems: [Schemas.file],
			}))?.[0];
			if (folder) {
				inputBox.value = folder.fsPath;
				await submit();
			}
		}));
		return new Promise<boolean>(resolve => {
			store.add(toDisposable(() => resolve(installed)));

			store.add(inputBox.onDidHide(() => {
				if (!installing) {
					store.dispose();
				}
			}));

			store.add(inputBox.onDidAccept(submit));
		});
	}
}

/**
 * The content folder of the plugin that `operations` installed with the ID `pluginId`, once the harness lists it.
 * `undefined` when the harness doesn't list it in time or reports no content folder.
 */
async function getInstalledPluginContentUri(operations: ICustomizationPluginOperations, pluginId: string, store: DisposableStore): Promise<URI | undefined> {
	const cts = store.add(new CancellationTokenSource());
	store.add(disposableTimeout(() => cts.cancel(), INSTALLED_PLUGIN_REVEAL_TIMEOUT));
	const installed = await waitForInstalledPlugin(constObservable(operations), plugin => plugin.id === pluginId, cts.token);
	return installed?.plugin.contentUri;
}

export const MANAGE_PLUGIN_MARKETPLACES_COMMAND_ID = 'workbench.action.chat.managePluginMarketplaces';

/**
 * Waits until `operations` has listed its marketplaces. Resolves `undefined` when the active session's harness stops
 * offering `operations` first, because they can't list them anymore then.
 */
async function waitForMarketplaceInventory(
	operations: ICustomizationMarketplaceOperations,
	activeOperations: IObservable<ICustomizationMarketplaceOperations | undefined>,
	store: DisposableStore,
): Promise<ICustomizationInventory<ICustomizationMarketplace> | undefined> {
	const cts = store.add(new CancellationTokenSource());
	store.add(autorun(reader => {
		if (activeOperations.read(reader) !== operations) {
			cts.cancel();
		}
	}));
	try {
		return await whenMarketplacesListed(operations, cts.token);
	} catch (error) {
		if (isCancellationError(error)) {
			return undefined;
		}
		throw error;
	}
}

export class AddPluginMarketplaceAction extends Action2 {
	static readonly ID = 'workbench.action.chat.addPluginMarketplace';

	constructor() {
		super({
			id: AddPluginMarketplaceAction.ID,
			title: localize2('addPluginMarketplace', "Add Plugin Marketplace"),
			category: CHAT_CATEGORY,
			precondition: ChatContextKeys.enabled,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const commandService = accessor.get(ICommandService);
		const quickInputService = accessor.get(IQuickInputService);
		const harnessService = accessor.get(ICustomizationHarnessService);
		const notificationService = accessor.get(INotificationService);
		const store = new DisposableStore();
		try {
			// Holds the active session's harness operations until the marketplace is added.
			const marketplaceOperations = derived(reader => harnessService.activeOperations.read(reader)?.marketplaces.read(reader));
			store.add(keepObserved(marketplaceOperations));
			const operations = marketplaceOperations.get();
			if (!operations) {
				notificationService.info(getPluginMarketplacesUnavailableMessage());
				return;
			}
			const inventory = await waitForMarketplaceInventory(operations, marketplaceOperations, store);
			if (!inventory) {
				return;
			}
			const added = await promptMarketplaceSource(quickInputService, inventory.items.map(marketplace => marketplace.source), async source => {
				await operations.add(source);
			});
			if (added) {
				await commandService.executeCommand(ManagePluginMarketplacesAction.ID);
			}
		} finally {
			store.dispose();
		}
	}
}

export class ManagePluginMarketplacesAction extends Action2 {
	static readonly ID = MANAGE_PLUGIN_MARKETPLACES_COMMAND_ID;

	constructor() {
		super({
			id: ManagePluginMarketplacesAction.ID,
			title: localize2('managePluginMarketplaces', 'Manage Plugin Marketplaces'),
			icon: Codicon.globe,
			category: CHAT_CATEGORY,
			precondition: ChatContextKeys.enabled,
			f1: true,
			menu: [{
				id: MenuId.ViewTitle,
				when: ContextKeyExpr.and(
					ContextKeyExpr.equals('view', InstalledAgentPluginsViewId),
					ChatContextKeys.Setup.hidden.negate(),
					ChatContextKeys.Setup.disabledInWorkspace.negate(),
				),
				group: 'navigation',
				order: 2,
			}],
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(ICommandService).executeCommand(AICustomizationManagementCommands.OpenEditor, {
			section: AICustomizationManagementSection.Plugins,
			sessionResource: accessor.get(ICustomizationHarnessService).activeSessionResource.get(),
			showPluginMarketplaces: true,
		});
	}
}

/**
 * Prompts for a marketplace source, validating it inline and keeping the input open
 * until `addMarketplace` succeeds. Resolves `true` once a marketplace was added.
 */
function promptMarketplaceSource(quickInputService: IQuickInputService, configuredSources: readonly string[], addMarketplace: (source: string) => Promise<void>): Promise<boolean> {
	const configuredIds = new Set(configuredSources.map(source => parseMarketplaceReference(normalizeMarketplaceSource(source))?.canonicalId));
	const getError = (value: string) => {
		const reference = parseMarketplaceReference(normalizeMarketplaceSource(value));
		if (!reference) {
			return localize('invalidMarketplaceSource', "Enter a valid GitHub repository, Git repository URL, or local repository URI.");
		}
		return configuredIds.has(reference.canonicalId) ? localize('marketplaceAlreadyConfigured', "This marketplace is already configured.") : undefined;
	};

	const store = new DisposableStore();
	const inputBox = store.add(quickInputService.createInputBox());
	inputBox.title = localize('addPluginMarketplace', "Add Plugin Marketplace");
	inputBox.placeholder = localize('pluginMarketplaceSourcePlaceholder', "owner/repo, Git URL, or local repository URI");
	inputBox.prompt = localize('marketplaceTrustPrompt', "Only add marketplaces you trust.");
	inputBox.ignoreFocusOut = true;

	return new Promise(resolve => {
		let added = false;
		const updateValidation = (value: string) => {
			const error = getError(value.trim());
			inputBox.severity = error ? Severity.Error : Severity.Ignore;
			inputBox.validationMessage = error;
			return error;
		};
		store.add(inputBox.onDidAccept(async () => {
			if (inputBox.busy || updateValidation(inputBox.value)) {
				return;
			}
			inputBox.busy = true;
			inputBox.enabled = false;
			try {
				await addMarketplace(normalizeMarketplaceSource(inputBox.value));
				if (!store.isDisposed) {
					added = true;
					inputBox.hide();
				}
			} catch (error) {
				if (!store.isDisposed) {
					inputBox.severity = Severity.Error;
					inputBox.validationMessage = localize('addMarketplaceFailed', "Failed to add marketplace: {0}", getErrorMessage(error));
				}
			} finally {
				if (!store.isDisposed) {
					inputBox.busy = false;
					inputBox.enabled = true;
				}
			}
		}));
		store.add(inputBox.onDidChangeValue(updateValidation));
		store.add(inputBox.onDidHide(() => {
			resolve(added);
			store.dispose();
		}));
		inputBox.show();
	});
}

export function registerChatPluginActions() {
	registerAction2(ManagePluginsAction);
	registerAction2(InstallFromSourceAction);
	registerAction2(AddPluginMarketplaceAction);
	registerAction2(ManagePluginMarketplacesAction);
}

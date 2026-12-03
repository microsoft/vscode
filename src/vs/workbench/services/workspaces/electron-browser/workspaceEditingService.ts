/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IWorkspaceFolderLocationService } from '../../../../platform/workspace/common/folderLocations.js';
import { localize } from '../../../../nls.js';
import { IWorkspaceEditingService } from '../common/workspaceEditing.js';
import { URI } from '../../../../base/common/uri.js';
import { parse } from '../../../../base/common/json.js';
import { hasWorkspaceFileExtension, isUntitledWorkspace, isWorkspaceIdentifier, IWorkspaceContextService, IWorkspaceIdentifier, toWorkspaceIdentifier } from '../../../../platform/workspace/common/workspace.js';
import { IJSONEditingService } from '../../configuration/common/jsonEditing.js';
import { IWorkspacesService } from '../../../../platform/workspaces/common/workspaces.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IAgentsModeService } from '../../agentsMode/common/agentsMode.js';
import { IExtensionService } from '../../extensions/common/extensions.js';
import { IWorkingCopyBackupService } from '../../workingCopy/common/workingCopyBackup.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { basename, joinPath } from '../../../../base/common/resources.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { applyEdits, setProperty } from '../../../../base/common/jsonEdit.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { getAgentsWorkspaceLabel, getOwnedSessionWorkspacesHome, toOwnedSessionWorkspaceFileName } from '../../sessions/common/sessionWorkspaces.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INativeWorkbenchEnvironmentService } from '../../environment/electron-browser/environmentService.js';
import { ILifecycleService, ShutdownReason } from '../../lifecycle/common/lifecycle.js';
import { IFileDialogService, IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILabelService, Verbosity } from '../../../../platform/label/common/label.js';
import { ITextFileService } from '../../textfile/common/textfiles.js';
import { IHostService } from '../../host/browser/host.js';
import { AbstractWorkspaceEditingService } from '../browser/abstractWorkspaceEditingService.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { WorkingCopyBackupService } from '../../workingCopy/common/workingCopyBackupService.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IEditableWorkspaceContextService, IWorkbenchConfigurationService } from '../../configuration/common/configuration.js';
import { IUserDataProfilesService } from '../../../../platform/userDataProfile/common/userDataProfile.js';
import { IUserDataProfileService } from '../../userDataProfile/common/userDataProfile.js';
import { ConfigurationTarget } from '../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../platform/log/common/log.js';

export class NativeWorkspaceEditingService extends AbstractWorkspaceEditingService {

	constructor(
		@IJSONEditingService jsonEditingService: IJSONEditingService,
		@IWorkspaceContextService contextService: IEditableWorkspaceContextService,
		@INativeHostService private nativeHostService: INativeHostService,
		@IWorkbenchConfigurationService configurationService: IWorkbenchConfigurationService,
		@IStorageService private storageService: IStorageService,
		@IExtensionService private extensionService: IExtensionService,
		@IWorkingCopyBackupService private workingCopyBackupService: IWorkingCopyBackupService,
		@INotificationService notificationService: INotificationService,
		@ICommandService commandService: ICommandService,
		@IFileService fileService: IFileService,
		@ITextFileService textFileService: ITextFileService,
		@IWorkspacesService workspacesService: IWorkspacesService,
		@INativeWorkbenchEnvironmentService environmentService: INativeWorkbenchEnvironmentService,
		@IFileDialogService fileDialogService: IFileDialogService,
		@IDialogService dialogService: IDialogService,
		@ILifecycleService private readonly lifecycleService: ILifecycleService,
		@ILabelService private readonly labelService: ILabelService,
		@IHostService hostService: IHostService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
		@IWorkspaceTrustManagementService workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IUserDataProfilesService userDataProfilesService: IUserDataProfilesService,
		@IUserDataProfileService userDataProfileService: IUserDataProfileService,
		@ILogService logService: ILogService,
		@IWorkspaceFolderLocationService workspaceFolderLocationService: IWorkspaceFolderLocationService,
		@IWorkspaceTrustEnablementService workspaceTrustEnablementService: IWorkspaceTrustEnablementService,
		@IAgentsModeService private readonly agentsModeService: IAgentsModeService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
	) {
		super(jsonEditingService, contextService, configurationService, notificationService, commandService, fileService, textFileService, workspacesService, environmentService, fileDialogService, dialogService, hostService, uriIdentityService, workspaceTrustManagementService, userDataProfilesService, userDataProfileService, logService, workspaceFolderLocationService, workspaceTrustEnablementService);

		this.registerListeners();
	}

	private registerListeners(): void {
		this._register(this.lifecycleService.onBeforeShutdown(e => {
			const saveOperation = this.saveUntitledBeforeShutdown(e.reason);
			e.veto(saveOperation, 'veto.untitledWorkspace');
		}));
	}

	private async saveUntitledBeforeShutdown(reason: ShutdownReason): Promise<boolean> {
		if (reason !== ShutdownReason.LOAD && reason !== ShutdownReason.CLOSE) {
			return false; // only interested when window is closing or loading
		}

		// In Agents mode the window shows other folders, but closing it closes its own workspace
		const windowWorkspace = this.agentsModeService.isActive ? this.agentsModeService.getWindowWorkspace() : undefined;
		const workspaceIdentifier = isWorkspaceIdentifier(windowWorkspace) ? windowWorkspace : this.getCurrentWorkspaceIdentifier();
		if (!workspaceIdentifier || !isUntitledWorkspace(workspaceIdentifier.configPath, this.environmentService)) {
			return false; // only care about untitled workspaces to ask for saving
		}

		const windowCount = await this.nativeHostService.getWindowCount();
		if (reason === ShutdownReason.CLOSE && !isMacintosh && windowCount === 1) {
			return false; // Windows/Linux: quits when last window is closed, so do not ask then
		}

		// An untitled workspace that its file names, such as one that opens a label of the Sessions list in its own
		// window, is always asked to be saved under its name or deleted
		const name = await this.readUntitledWorkspaceName(workspaceIdentifier);
		if (name) {
			return this.saveOrDeleteNamedUntitledWorkspace(workspaceIdentifier, name);
		}

		const confirmSaveUntitledWorkspace = this.configurationService.getValue<boolean>('window.confirmSaveUntitledWorkspace') !== false;
		if (!confirmSaveUntitledWorkspace) {
			await this.workspacesService.deleteUntitledWorkspace(workspaceIdentifier);

			return false; // no confirmation configured
		}

		let canceled = false;
		const { result, checkboxChecked } = await this.dialogService.prompt<boolean>({
			type: Severity.Warning,
			message: localize('saveWorkspaceMessage', "Do you want to save your workspace configuration as a file?"),
			detail: localize('saveWorkspaceDetail', "Save your workspace if you plan to open it again."),
			buttons: [
				{
					label: localize({ key: 'save', comment: ['&& denotes a mnemonic'] }, "&&Save"),
					run: () => this.saveUntitledWorkspaceAs(workspaceIdentifier)
				},
				{
					label: localize({ key: 'doNotSave', comment: ['&& denotes a mnemonic'] }, "Do&&n't Save"),
					run: async () => {
						await this.workspacesService.deleteUntitledWorkspace(workspaceIdentifier);

						return false;
					}
				}
			],
			cancelButton: {
				run: () => {
					canceled = true;

					return true; // veto
				}
			},
			checkbox: {
				label: localize('doNotAskAgain', "Always discard untitled workspaces without asking")
			}
		});

		if (!canceled && checkboxChecked) {
			await this.configurationService.updateValue('window.confirmSaveUntitledWorkspace', false, ConfigurationTarget.USER);
		}

		return result;
	}

	/** The `name` property of an untitled workspace's file, if it has one. */
	private async readUntitledWorkspaceName(workspaceIdentifier: IWorkspaceIdentifier): Promise<string | undefined> {
		try {
			const name = parse((await this.fileService.readFile(workspaceIdentifier.configPath)).value.toString())?.name;
			return typeof name === 'string' && name.trim() ? name.trim() : undefined;
		} catch {
			return undefined;
		}
	}

	private async saveOrDeleteNamedUntitledWorkspace(workspaceIdentifier: IWorkspaceIdentifier, name: string): Promise<boolean> {
		const { result } = await this.dialogService.prompt<boolean>({
			type: Severity.Warning,
			message: localize('saveNamedWorkspaceMessage', "Do you want to save {0}?", getAgentsWorkspaceLabel(name)),
			detail: localize('saveNamedWorkspaceDetail', "Save it to open it again from Open Recent. If you delete it, its sessions are kept."),
			buttons: [
				{
					label: localize({ key: 'save', comment: ['&& denotes a mnemonic'] }, "&&Save"),
					run: () => this.saveNamedUntitledWorkspace(workspaceIdentifier, name)
				},
				{
					label: localize({ key: 'delete', comment: ['&& denotes a mnemonic'] }, "&&Delete"),
					run: async () => {
						await this.workspacesService.deleteUntitledWorkspace(workspaceIdentifier);

						return false;
					}
				}
			],
			cancelButton: {
				run: () => true // veto
			}
		});

		return result;
	}

	/**
	 * Saves a named untitled workspace where the Agents window keeps its own workspace files, under a name the user confirms
	 * or changes: where the file is kept is not the user's concern. Resolves to whether to veto the shutdown.
	 */
	private async saveNamedUntitledWorkspace(workspaceIdentifier: IWorkspaceIdentifier, name: string): Promise<boolean> {
		const newName = (await this.quickInputService.input({
			title: localize('saveNamedWorkspaceTitle', "Save"),
			prompt: localize('saveNamedWorkspacePrompt', "Name to save it under"),
			value: name,
			validateInput: async value => value.trim() ? undefined : localize('saveNamedWorkspaceEmpty', "Provide a name."),
		}))?.trim();
		if (!newName) {
			return true; // keep veto if no name was provided
		}

		try {
			const contents = (await this.fileService.readFile(workspaceIdentifier.configPath)).value.toString();
			const renamed = applyEdits(contents, setProperty(contents, ['name'], newName, { insertSpaces: false, tabSize: 4, eol: '\n' }));
			await this.fileService.writeFile(workspaceIdentifier.configPath, VSBuffer.fromString(renamed));
		} catch (error) {
			return true; // keep veto, nothing was saved
		}

		const target = joinPath(getOwnedSessionWorkspacesHome(this.environmentService.untitledWorkspacesHome), generateUuid(), toOwnedSessionWorkspaceFileName(newName));
		return this.saveUntitledWorkspaceTo(workspaceIdentifier, target, getAgentsWorkspaceLabel(newName));
	}

	/** Saves an untitled workspace under a path the user picks and deletes it; resolves to whether to veto the shutdown. */
	private async saveUntitledWorkspaceAs(workspaceIdentifier: IWorkspaceIdentifier): Promise<boolean> {
		const newWorkspacePath = await this.pickNewWorkspacePath();
		if (!newWorkspacePath || !hasWorkspaceFileExtension(newWorkspacePath)) {
			return true; // keep veto if no target was provided
		}

		return this.saveUntitledWorkspaceTo(workspaceIdentifier, newWorkspacePath);
	}

	/**
	 * Saves an untitled workspace to `newWorkspacePath`, remembers it as recently opened, under `label` when given, and
	 * deletes the untitled one.
	 */
	private async saveUntitledWorkspaceTo(workspaceIdentifier: IWorkspaceIdentifier, newWorkspacePath: URI, label?: string): Promise<boolean> {
		try {
			await this.saveWorkspaceAs(workspaceIdentifier, newWorkspacePath);

			// Make sure to add the new workspace to the history to find it again
			const newWorkspaceIdentifier = await this.workspacesService.getWorkspaceIdentifier(newWorkspacePath);
			await this.workspacesService.addRecentlyOpened([{
				label: label ?? this.labelService.getWorkspaceLabel(newWorkspaceIdentifier, { verbose: Verbosity.LONG }),
				workspace: newWorkspaceIdentifier,
				remoteAuthority: this.environmentService.remoteAuthority // remember whether this was a remote window
			}]);

			// Delete the untitled one
			await this.workspacesService.deleteUntitledWorkspace(workspaceIdentifier);
		} catch (error) {
			// ignore
		}

		return false;
	}

	override async isValidTargetWorkspacePath(workspaceUri: URI): Promise<boolean> {
		const windows = await this.nativeHostService.getWindows({ includeAuxiliaryWindows: false });

		// Prevent overwriting a workspace that is currently opened in another window
		if (windows.some(window => isWorkspaceIdentifier(window.workspace) && this.uriIdentityService.extUri.isEqual(window.workspace.configPath, workspaceUri))) {
			await this.dialogService.info(
				localize('workspaceOpenedMessage', "Unable to save workspace '{0}'", basename(workspaceUri)),
				localize('workspaceOpenedDetail', "The workspace is already opened in another window. Please close that window first and then try again.")
			);

			return false;
		}

		return true; // OK
	}

	/**
	 * Leaves Agents mode, if the window is in it, and returns how to go back into it when the window does not enter the
	 * new workspace after all: entering initializes the configuration with the new workspace before the main process can
	 * decline it, so going back shows the window's own workspace again.
	 */
	private async leaveAgentsMode(): Promise<() => Promise<void>> {
		if (!this.agentsModeService.isActive) {
			return async () => { };
		}
		await this.agentsModeService.setActive(false);
		return async () => {
			try {
				await this.agentsModeService.reenter();
			} catch (error) {
				this.logService.error(error);
			}
		};
	}

	async enterWorkspace(workspaceUri: URI): Promise<void> {
		const stopped = await this.extensionService.stopExtensionHosts(localize('restartExtensionHost.reason', "Opening a multi-root workspace"));
		if (!stopped) {
			return;
		}

		let restoreAgentsMode: (() => Promise<void>) | undefined;
		let entered = false;
		try {
			// The window shows its own workspace again before it enters the new one
			restoreAgentsMode = await this.leaveAgentsMode();

			const oldWorkspace = toWorkspaceIdentifier(this.contextService.getWorkspace());
			const enterWorkspace = async () => {
				const result = await this.doEnterWorkspace(workspaceUri);
				if (result) {
					entered = true;

					// Migrate storage to new workspace
					await this.storageService.switch(result.workspace, true /* preserve data */);

					// Reinitialize backup service
					if (this.workingCopyBackupService instanceof WorkingCopyBackupService) {
						const newBackupWorkspaceHome = result.backupPath ? URI.file(result.backupPath).with({ scheme: this.environmentService.userRoamingDataHome.scheme }) : undefined;
						this.workingCopyBackupService.reinitialize(newBackupWorkspaceHome);
					}
				}

				return result;
			};
			const result = this.workingCopyBackupService instanceof WorkingCopyBackupService
				? await this.workingCopyBackupService.withBackupPathTransition(enterWorkspace)
				: await enterWorkspace();
			if (result) {
				// Fire event to allow participants to join
				await this.fireDidEnterWorkspace(oldWorkspace, result.workspace);
			} else {
				await restoreAgentsMode(); // the window stays in its workspace
			}
		} catch (error) {
			// Once the main process entered the new workspace, the window must not go back into the mode of the old one
			if (!entered) {
				await restoreAgentsMode?.();
			}
			try {
				await this.extensionService.startExtensionHosts();
			} catch (restartError) {
				this.logService.error(restartError);
			}
			throw error;
		}

		// TODO@aeschli: workaround until restarting works
		if (this.environmentService.remoteAuthority) {
			this.hostService.reload();
		}

		// Restart the extension host: entering a workspace means a new location for
		// storage and potentially a change in the workspace.rootPath property.
		else {
			this.extensionService.startExtensionHosts();
		}
	}
}

registerSingleton(IWorkspaceEditingService, NativeWorkspaceEditingService, InstantiationType.Delayed);

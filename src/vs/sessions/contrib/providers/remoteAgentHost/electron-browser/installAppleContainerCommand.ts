/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage, isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../../nls.js';
import { compareAppleContainerVersions, IAppleContainerInstallation, IAppleContainerInstallerService, IAppleContainerRelease } from '../../../../../platform/agentHost/common/appleContainerInstaller.js';
import { RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsMacNativeContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ByteSize } from '../../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { NotificationTelemetryId } from '../../../../../platform/notification/common/notificationTelemetry.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { SessionsCategories } from '../../../../../workbench/contrib/sessions/common/categories.js';
import { DevContainerAgentHostEnabledSettingId, DevContainerAppleContainerEnabledSettingId } from '../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';

const InstallAppleContainerCommandId = 'sessions.devContainer.installAppleContainer';

function getUnsupportedMessage(installation: IAppleContainerInstallation): string | undefined {
	switch (installation.unsupported) {
		case 'platform':
			return localize('installAppleContainer.unsupportedPlatform', "Apple container is only available on macOS.");
		case 'architecture':
			return localize('installAppleContainer.unsupportedArchitecture', "Apple container needs a Mac with Apple silicon.");
		case 'macOSVersion':
			return installation.macOSVersion
				? localize('installAppleContainer.unsupportedMacOSVersion', "Apple container needs macOS 26 or later. This Mac runs macOS {0}.", installation.macOSVersion)
				: localize('installAppleContainer.unsupportedMacOS', "Apple container needs macOS 26 or later.");
		default:
			return undefined;
	}
}

registerAction2(class InstallAppleContainerAction extends Action2 {
	constructor() {
		super({
			id: InstallAppleContainerCommandId,
			title: localize2('installAppleContainer', "Install Apple Container"),
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: ContextKeyExpr.and(
				IsMacNativeContext,
				ChatContextKeys.enabled,
				ContextKeyExpr.equals(`config.${RemoteAgentHostsEnabledSettingId}`, true),
				ContextKeyExpr.equals(`config.${DevContainerAgentHostEnabledSettingId}`, true),
				ContextKeyExpr.equals(`config.${DevContainerAppleContainerEnabledSettingId}`, true),
			),
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const installerService = accessor.get(IAppleContainerInstallerService);
		const notificationService = accessor.get(INotificationService);
		const dialogService = accessor.get(IDialogService);
		const progressService = accessor.get(IProgressService);

		const notifyError = (message: string) => notificationService.notify({ severity: Severity.Error, telemetry: NotificationTelemetryId.AppleContainerInstallError, message });
		const notifyResult = (message: string) => notificationService.notify({ severity: Severity.Info, telemetry: NotificationTelemetryId.AppleContainerInstallResult, message });

		let installation: IAppleContainerInstallation;
		let latest: IAppleContainerRelease;
		try {
			installation = await installerService.getInstallation();
			const unsupported = getUnsupportedMessage(installation);
			if (unsupported) {
				notificationService.notify({ severity: Severity.Warning, telemetry: NotificationTelemetryId.AppleContainerInstallError, message: unsupported });
				return;
			}
			if (installation.otherExecutable) {
				notifyResult(installation.installedVersion
					? localize('installAppleContainer.otherExecutableVersion', "Dev Containers use Apple container {0} at {1}, which Apple's installer package doesn't update. Update it the way you installed it, for example with Homebrew.", installation.installedVersion, installation.otherExecutable)
					: localize('installAppleContainer.otherExecutable', "Dev Containers use Apple container at {0}, which Apple's installer package doesn't update. Update it the way you installed it, for example with Homebrew.", installation.otherExecutable));
				return;
			}
			if (installation.versionUnknown) {
				notifyError(localize('installAppleContainer.versionUnknown', "Could not read the version of the installed Apple container. Check that `container --version` works, or uninstall it with uninstall-container.sh, then try again."));
				return;
			}
			latest = await progressService.withProgress({
				location: ProgressLocation.Notification,
				telemetry: NotificationTelemetryId.AppleContainerInstall,
				title: localize('installAppleContainer.checking', "Looking up the latest release of Apple container..."),
				delay: 500,
			}, () => installerService.getLatestRelease());
		} catch (error) {
			notifyError(localize('installAppleContainer.lookupFailed', "Could not look up the latest release of Apple container: {0}", getErrorMessage(error)));
			return;
		}

		const installedVersion = installation.installedVersion;
		if (installedVersion) {
			const comparison = compareAppleContainerVersions(installedVersion, latest.version);
			if (comparison === 0) {
				notifyResult(localize('installAppleContainer.upToDate', "Apple container {0} is installed. It is the latest release.", installedVersion));
				return;
			}
			if (comparison > 0) {
				notifyResult(localize('installAppleContainer.newer', "Apple container {0} is installed, which is newer than the latest release, {1}.", installedVersion, latest.version));
				return;
			}
		}

		const size = ByteSize.formatSize(latest.size);
		const { confirmed } = await dialogService.confirm(installedVersion ? {
			message: localize('installAppleContainer.confirmUpdate', "Update Apple container from {0} to {1}?", installedVersion, latest.version),
			detail: localize('installAppleContainer.confirmUpdateDetail', "This downloads Apple's installer package ({0}) from GitHub, verifies that Apple signed and notarized it, and opens it with macOS Installer, which asks for an administrator password.\n\nUpdating stops Apple container's services first, which stops its running containers, including Dev Containers.", size),
			primaryButton: localize({ key: 'installAppleContainer.update', comment: ['&& denotes a mnemonic'] }, "&&Update"),
		} : {
			message: localize('installAppleContainer.confirmInstall', "Install Apple container {0}?", latest.version),
			detail: localize('installAppleContainer.confirmInstallDetail', "Apple container runs Dev Containers in lightweight virtual machines on this Mac. This downloads Apple's installer package ({0}) from GitHub, verifies that Apple signed and notarized it, and opens it with macOS Installer, which asks for an administrator password.", size),
			primaryButton: localize({ key: 'installAppleContainer.install', comment: ['&& denotes a mnemonic'] }, "&&Install"),
		});
		if (!confirmed) {
			return;
		}

		const version = latest.version;
		const installId = generateUuid();
		const store = new DisposableStore();
		try {
			const installed = await progressService.withProgress({
				location: ProgressLocation.Notification,
				telemetry: NotificationTelemetryId.AppleContainerInstall,
				title: localize('installAppleContainer.installing', "Installing Apple container {0}", version),
				cancellable: true,
			}, progress => {
				let reportedPercent = 0;
				store.add(installerService.onDidChangeInstallProgress(event => {
					if (event.installId !== installId) {
						return;
					}
					switch (event.step) {
						case 'download': {
							const percent = event.totalBytes ? Math.min(100, Math.floor(100 * (event.receivedBytes ?? 0) / event.totalBytes)) : 0;
							progress.report({ message: localize('installAppleContainer.downloading', "Downloading... {0}%", percent), increment: percent - reportedPercent, total: 100 });
							reportedPercent = percent;
							break;
						}
						case 'verify':
							progress.report({ message: localize('installAppleContainer.verifying', "Verifying the package's signature...") });
							break;
						case 'stopServices':
							progress.report({ message: localize('installAppleContainer.stoppingServices', "Stopping Apple container's services...") });
							break;
						case 'installer':
							progress.report({ message: localize('installAppleContainer.waitingForInstaller', "Waiting for macOS Installer to finish...") });
							break;
					}
				}));
				return installerService.install(installId, version);
			}, () => installerService.cancelInstall(installId));
			if (installed.installedVersion && compareAppleContainerVersions(installed.installedVersion, version) >= 0) {
				notifyResult(localize('installAppleContainer.installed', "Apple container {0} is installed. Dev Containers can now use it.", installed.installedVersion));
			} else {
				notifyResult(localize('installAppleContainer.notInstalled', "Apple container {0} was not installed. macOS Installer quit before it finished.", version));
			}
		} catch (error) {
			if (!isCancellationError(error)) {
				notifyError(localize('installAppleContainer.failed', "Could not install Apple container: {0}", getErrorMessage(error)));
			}
		} finally {
			store.dispose();
		}
	}
});

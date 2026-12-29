/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export const APPLE_CONTAINER_INSTALLER_CHANNEL = 'appleContainerInstaller';

/** Why this computer can't run Apple's container: it is not a Mac, has no Apple silicon, or runs a macOS older than 26. */
export type AppleContainerUnsupportedReason = 'platform' | 'architecture' | 'macOSVersion';

/** Whether this computer can run Apple's container, and which version of it is installed. */
export interface IAppleContainerInstallation {
	readonly unsupported?: AppleContainerUnsupportedReason;
	/** The macOS version, e.g. `26.1`, when known. */
	readonly macOSVersion?: string;
	/** The version of the `container` CLI that Dev Containers use. */
	readonly installedVersion?: string;
	/** Whether there is a `container` CLI that Dev Containers use, but its version could not be read. */
	readonly versionUnknown?: boolean;
	/** The `container` CLI that Dev Containers use, when it is not the one that Apple's installer package installs, e.g. one from Homebrew. */
	readonly otherExecutable?: string;
}

/** A release of Apple's container that has a signed installer package. */
export interface IAppleContainerRelease {
	readonly version: string;
	/** The size of its installer package in bytes. */
	readonly size: number;
}

export type AppleContainerInstallStep = 'download' | 'verify' | 'stopServices' | 'installer';

export interface IAppleContainerInstallProgress {
	readonly installId: string;
	readonly step: AppleContainerInstallStep;
	/** The bytes downloaded so far, during `download`. */
	readonly receivedBytes?: number;
	readonly totalBytes?: number;
}

export const IAppleContainerInstallerService = createDecorator<IAppleContainerInstallerService>('appleContainerInstallerService');

/** Installs Apple's container on this computer from its GitHub releases. Desktop clients run it in their shared process; remote hosts don't offer it. */
export interface IAppleContainerInstallerService {
	readonly _serviceBrand: undefined;

	/** Progress of {@link install}. */
	readonly onDidChangeInstallProgress: Event<IAppleContainerInstallProgress>;

	getInstallation(): Promise<IAppleContainerInstallation>;
	/** The latest release. Rejects when it has no signed installer package. */
	getLatestRelease(): Promise<IAppleContainerRelease>;
	/**
	 * Downloads a release's signed installer package to a temporary folder, verifies that Apple signed and notarized it,
	 * stops Apple's container services when they run, and opens the package with macOS Installer, which asks for an
	 * administrator password. Resolves with the installation once Installer quits, also when the user cancelled it there,
	 * or right away when the CLI that Dev Containers use has the version or a newer one. Rejects when that CLI is an
	 * {@link IAppleContainerInstallation.otherExecutable} or has an {@link IAppleContainerInstallation.versionUnknown unknown
	 * version}, and with a cancellation error after {@link cancelInstall}, which
	 * leaves Installer open; other installations are rejected until it quits.
	 */
	install(installId: string, version: string): Promise<IAppleContainerInstallation>;
	cancelInstall(installId: string): Promise<void>;
}

/** Compares release versions like `1.7.1` part by part. */
export function compareAppleContainerVersions(a: string, b: string): number {
	const aParts = a.split('.');
	const bParts = b.split('.');
	for (let i = 0; i < Math.max(aParts.length, bParts.length); i++) {
		const difference = (parseInt(aParts[i] ?? '0', 10) || 0) - (parseInt(bParts[i] ?? '0', 10) || 0);
		if (difference !== 0) {
			return difference;
		}
	}
	return 0;
}

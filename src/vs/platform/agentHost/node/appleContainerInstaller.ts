/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { createWriteStream } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { release, tmpdir } from 'os';
import { raceCancellationError } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError, getErrorMessage, isCancellationError } from '../../../base/common/errors.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { vArray, vNumber, vObj, vOptionalProp, vString, vUnknown } from '../../../base/common/validation.js';
import { localize } from '../../../nls.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { INativeEnvironmentService } from '../../environment/common/environment.js';
import { ILogService } from '../../log/common/log.js';
import { asJson, IRequestService, isSuccess } from '../../request/common/request.js';
import { getResolvedShellEnv } from '../../shell/node/shellEnv.js';
import { AppleContainerUnsupportedReason, compareAppleContainerVersions, IAppleContainerInstallation, IAppleContainerInstallerService, IAppleContainerInstallProgress, IAppleContainerRelease } from '../common/appleContainerInstaller.js';
import { findContainerExecutable } from './containerWrapper/appleContainerCli.js';

const LOG_PREFIX = '[AppleContainerInstaller]';
const releasesApiUrl = 'https://api.github.com/repos/apple/container/releases';
const downloadUrlPrefix = 'https://github.com/apple/container/releases/download/';
/** Where Apple's installer package puts the `container` CLI. */
const containerCliPath = '/usr/local/bin/container';
/** The team of Apple's Developer ID that signs the installer packages of Apple's container. */
const appleContainerTeamId = 'UPBK2H6LZM';
const versionPattern = /^\d+(?:\.\d+)*$/;
const progressThrottleMs = 250;

const releaseValidator = vObj({
	tag_name: vString(),
	assets: vArray(vObj({
		name: vString(),
		browser_download_url: vString(),
		size: vNumber(),
		digest: vOptionalProp(vUnknown()),
	})),
});

/** The signed installer package of a release of Apple's container. */
export interface IAppleContainerInstallerPackage {
	readonly version: string;
	readonly name: string;
	readonly url: string;
	readonly size: number;
	/** The SHA-256 digest that GitHub reports for the package, in lowercase hex. */
	readonly sha256?: string;
}

/**
 * Selects the signed installer package of a release from GitHub's releases API. Like Apple's `update-container.sh`, it
 * accepts both names Apple has published it under, and never the unsigned package.
 */
export function getAppleContainerInstallerPackage(release: unknown): IAppleContainerInstallerPackage | undefined {
	const { content } = releaseValidator.validate(release);
	if (!content || !versionPattern.test(content.tag_name)) {
		return undefined;
	}
	const version = content.tag_name;
	const asset = ['container-installer-signed.pkg', `container-${version}-installer-signed.pkg`]
		.map(name => content.assets.find(asset => asset.name === name))
		.find(asset => asset !== undefined);
	if (!asset || !asset.browser_download_url.startsWith(`${downloadUrlPrefix}${version}/`)) {
		return undefined;
	}
	const sha256 = typeof asset.digest === 'string' ? /^sha256:(?<hash>[0-9a-f]{64})$/i.exec(asset.digest)?.groups?.hash.toLowerCase() : undefined;
	return { version, name: asset.name, url: asset.browser_download_url, size: asset.size, ...(sha256 ? { sha256 } : {}) };
}

function getLines(output: string): string[] {
	return output.split(/\r?\n/).map(line => line.trim());
}

/** Whether `pkgutil --check-signature` reports a package that the Developer ID of Apple's container team signed and Apple notarized. */
export function isAppleContainerPackageSignature(output: string): boolean {
	const lines = getLines(output);
	const leafCertificate = lines.find(line => /^1\.\s/.test(line));
	return lines.includes('Status: signed by a developer certificate issued by Apple for distribution')
		&& lines.includes('Notarization: trusted by the Apple notary service')
		&& !!leafCertificate && new RegExp(`^1\\.\\s+Developer ID Installer: .+ \\(${appleContainerTeamId}\\)$`).test(leafCertificate);
}

/** Whether `spctl --assess --type install -vv` accepts a package as notarized and signed with the Developer ID of Apple's container team. */
export function isAppleContainerPackageAssessment(output: string): boolean {
	const lines = getLines(output);
	return lines.some(line => line.endsWith(': accepted'))
		&& lines.includes('source=Notarized Developer ID')
		&& lines.some(line => new RegExp(`^origin=Developer ID Installer: .+ \\(${appleContainerTeamId}\\)$`).test(line));
}

/** The version in the output of `container --version`, e.g. `container CLI version 1.7.1 (build: release, commit: a15b460)`. */
export function parseAppleContainerVersion(output: string): string | undefined {
	return /\bversion\s+v?(?<version>\d+(?:\.\d+)+)/.exec(output)?.groups?.version;
}

export interface ICommandResult {
	readonly code: number;
	readonly stdout: string;
	readonly stderr: string;
}

function runCommand(command: string, args: readonly string[], token: CancellationToken): Promise<ICommandResult> {
	return new Promise((resolve, reject) => {
		if (token.isCancellationRequested) {
			reject(new CancellationError());
			return;
		}
		const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		const cancellationListener = token.onCancellationRequested(() => child.kill());
		child.stdout.on('data', data => stdout += data.toString());
		child.stderr.on('data', data => stderr += data.toString());
		child.once('error', error => {
			cancellationListener.dispose();
			reject(error);
		});
		child.once('close', code => {
			cancellationListener.dispose();
			if (token.isCancellationRequested) {
				reject(new CancellationError());
			} else {
				resolve({ code: code ?? -1, stdout, stderr });
			}
		});
	});
}

export class AppleContainerInstallerService extends Disposable implements IAppleContainerInstallerService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeInstallProgress = this._register(new Emitter<IAppleContainerInstallProgress>());
	readonly onDidChangeInstallProgress = this._onDidChangeInstallProgress.event;

	private readonly _installs = new Map<string, CancellationTokenSource>();
	/** Until macOS Installer quits, which it doesn't when the installation that opened it is cancelled. */
	private _installerRunning: Promise<void> | undefined;

	constructor(
		@ILogService private readonly _logService: ILogService,
		@IRequestService private readonly _requestService: IRequestService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@INativeEnvironmentService private readonly _environmentService: INativeEnvironmentService,
	) {
		super();
	}

	async getInstallation(): Promise<IAppleContainerInstallation> {
		const darwinVersion = this._getDarwinVersion();
		if (darwinVersion === undefined) {
			return { unsupported: 'platform' };
		}
		const [macOSVersion, appleSilicon, cli] = await Promise.all([this._getMacOSVersion(), this._isAppleSilicon(), this._getInstalledCli()]);
		// macOS 26 is Darwin 25.
		const unsupported: AppleContainerUnsupportedReason | undefined = !appleSilicon ? 'architecture' : darwinVersion < 25 ? 'macOSVersion' : undefined;
		return {
			...(unsupported ? { unsupported } : {}),
			...(macOSVersion ? { macOSVersion } : {}),
			...(cli?.version ? { installedVersion: cli.version } : {}),
			...(cli && !cli.version ? { versionUnknown: true } : {}),
			...(cli && cli.executable !== containerCliPath ? { otherExecutable: cli.executable } : {}),
		};
	}

	async getLatestRelease(): Promise<IAppleContainerRelease> {
		const { version, size } = await this._fetchRelease(`${releasesApiUrl}/latest`, CancellationToken.None);
		return { version, size };
	}

	async install(installId: string, version: string): Promise<IAppleContainerInstallation> {
		if (this._installs.size > 0 || this._installerRunning) {
			throw new Error(localize('appleContainerInstaller.busy', "Apple container is already being installed."));
		}
		const tokenSource = new CancellationTokenSource();
		this._installs.set(installId, tokenSource);
		try {
			return await this._install(installId, version, tokenSource.token);
		} finally {
			this._installs.delete(installId);
			tokenSource.dispose();
		}
	}

	async cancelInstall(installId: string): Promise<void> {
		this._installs.get(installId)?.cancel();
	}

	private async _install(installId: string, version: string, token: CancellationToken): Promise<IAppleContainerInstallation> {
		const installation = await this.getInstallation();
		if (installation.unsupported) {
			throw new Error(localize('appleContainerInstaller.unsupported', "Apple container needs macOS 26 or later on a Mac with Apple silicon."));
		}
		if (!versionPattern.test(version)) {
			throw new Error(`Invalid Apple container version: ${version}`);
		}
		if (installation.otherExecutable) {
			throw new Error(localize('appleContainerInstaller.otherExecutable', "Dev Containers use Apple container at {0}, which its installer package doesn't update.", installation.otherExecutable));
		}
		// Without its version, the installation could be a downgrade, and it would not stop the CLI's services first.
		if (installation.versionUnknown) {
			throw new Error(localize('appleContainerInstaller.versionUnknown', "Could not read the version of Apple container at {0}. Check that `{0} --version` works, or uninstall it with uninstall-container.sh, then try again.", containerCliPath));
		}
		// Another window may have installed it since the user confirmed, or the user installed a newer version.
		if (installation.installedVersion && compareAppleContainerVersions(installation.installedVersion, version) >= 0) {
			this._logService.info(`${LOG_PREFIX} Apple container ${installation.installedVersion} is installed, not installing ${version}`);
			return installation;
		}
		const installerPackage = await this._fetchRelease(`${releasesApiUrl}/tags/${version}`, token);
		const folder = await mkdtemp(join(tmpdir(), 'vscode-apple-container-'));
		let removeFolder = true;
		try {
			const file = join(folder, installerPackage.name);
			await this._download(installId, installerPackage, file, token);

			this._onDidChangeInstallProgress.fire({ installId, step: 'verify' });
			await this._verify(file, token);

			// Apple's update script refuses to replace a version whose services run.
			if (installation.installedVersion && (await this._runCommand(containerCliPath, ['system', 'status'], token)).code === 0) {
				this._onDidChangeInstallProgress.fire({ installId, step: 'stopServices' });
				const result = await this._runCommand(containerCliPath, ['system', 'stop'], token);
				if (result.code !== 0) {
					throw new Error(localize('appleContainerInstaller.stopFailed', "Could not stop Apple container's services (exit {0}): {1}", result.code, (result.stderr || result.stdout).trim()));
				}
			}

			this._onDidChangeInstallProgress.fire({ installId, step: 'installer' });
			this._logService.info(`${LOG_PREFIX} Opening the installer package of Apple container ${installerPackage.version} with macOS Installer`);
			const installer = this._runCommand('/usr/bin/open', ['-W', '-b', 'com.apple.installer', file], CancellationToken.None);
			// Cancelling leaves Installer open, so no other installation starts until it quits.
			const installerRunning = this._installerRunning = installer.then(() => undefined, () => undefined);
			void installerRunning.then(() => {
				if (this._installerRunning === installerRunning) {
					this._installerRunning = undefined;
				}
			});
			let result: ICommandResult;
			try {
				result = await raceCancellationError(installer, token);
			} catch (error) {
				if (isCancellationError(error)) {
					// Installer may still read the package, so the folder is removed once Installer quits.
					removeFolder = false;
					void installerRunning.then(() => this._removeFolder(folder));
				}
				throw error;
			}
			if (result.code !== 0) {
				throw new Error(localize('appleContainerInstaller.installerFailed', "Could not open macOS Installer (exit {0}): {1}", result.code, result.stderr.trim()));
			}
			const installed = await this.getInstallation();
			this._logService.info(`${LOG_PREFIX} Installer quit; installed version: ${installed.installedVersion ?? 'none'}`);
			return installed;
		} finally {
			if (removeFolder) {
				await this._removeFolder(folder);
			}
		}
	}

	protected async _fetchRelease(url: string, token: CancellationToken): Promise<IAppleContainerInstallerPackage> {
		const context = await this._requestService.request({
			type: 'GET',
			url,
			headers: { 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
			callSite: 'appleContainerInstaller.release',
		}, token);
		if (!isSuccess(context)) {
			context.stream.destroy();
			throw new Error(localize('appleContainerInstaller.releaseFailed', "Could not look up the release of Apple container on GitHub (HTTP {0}).", context.res.statusCode ?? 0));
		}
		const installerPackage = getAppleContainerInstallerPackage(await asJson(context));
		if (!installerPackage) {
			throw new Error(localize('appleContainerInstaller.noPackage', "The release of Apple container on GitHub has no signed installer package."));
		}
		return installerPackage;
	}

	protected async _download(installId: string, installerPackage: IAppleContainerInstallerPackage, file: string, token: CancellationToken): Promise<void> {
		this._onDidChangeInstallProgress.fire({ installId, step: 'download', receivedBytes: 0, totalBytes: installerPackage.size });
		// GitHub redirects to a signed URL, which the request log must not show.
		const context = await this._requestService.request({ type: 'GET', url: installerPackage.url, logUrl: false, callSite: 'appleContainerInstaller.download' }, token);
		if (!isSuccess(context)) {
			context.stream.destroy();
			throw new Error(localize('appleContainerInstaller.downloadFailed', "Could not download the installer package of Apple container (HTTP {0}).", context.res.statusCode ?? 0));
		}
		const hash = createHash('sha256');
		let receivedBytes = 0;
		await new Promise<void>((resolve, reject) => {
			const out = createWriteStream(file, { mode: 0o600 });
			let settled = false;
			let lastProgress = 0;
			const settle = (error?: unknown) => {
				if (settled) {
					return;
				}
				settled = true;
				cancellationListener.dispose();
				if (error) {
					context.stream.destroy();
					out.destroy();
					reject(error);
				} else {
					resolve();
				}
			};
			const cancellationListener = token.onCancellationRequested(() => settle(new CancellationError()));
			out.on('error', settle);
			out.on('finish', () => settle());
			out.on('drain', () => context.stream.resume());
			context.stream.on('data', chunk => {
				receivedBytes += chunk.byteLength;
				hash.update(chunk.buffer);
				const now = Date.now();
				if (now - lastProgress >= progressThrottleMs) {
					lastProgress = now;
					this._onDidChangeInstallProgress.fire({ installId, step: 'download', receivedBytes, totalBytes: installerPackage.size });
				}
				if (!out.write(chunk.buffer)) {
					context.stream.pause();
				}
			});
			context.stream.on('end', () => out.end());
			context.stream.on('error', settle);
		});
		this._onDidChangeInstallProgress.fire({ installId, step: 'download', receivedBytes, totalBytes: installerPackage.size });
		if (receivedBytes !== installerPackage.size || (installerPackage.sha256 && hash.digest('hex') !== installerPackage.sha256)) {
			throw new Error(localize('appleContainerInstaller.checksumMismatch', "The downloaded installer package of Apple container does not match the release on GitHub."));
		}
	}

	/** Refuses packages that the Developer ID of Apple's container team didn't sign or that Apple didn't notarize. */
	private async _verify(file: string, token: CancellationToken): Promise<void> {
		const signature = await this._runCommand('/usr/sbin/pkgutil', ['--check-signature', file], token);
		if (signature.code !== 0 || !isAppleContainerPackageSignature(signature.stdout)) {
			this._logService.error(`${LOG_PREFIX} Unexpected signature of the installer package (exit ${signature.code}):\n${signature.stdout}${signature.stderr}`);
			throw new Error(localize('appleContainerInstaller.signature', "The downloaded installer package of Apple container is not signed by Apple's Developer ID or not notarized. It was not installed."));
		}
		// spctl writes its assessment to stderr.
		const assessment = await this._runCommand('/usr/sbin/spctl', ['--assess', '--type', 'install', '-vv', file], token);
		if (assessment.code !== 0 || !isAppleContainerPackageAssessment(assessment.stdout + assessment.stderr)) {
			this._logService.error(`${LOG_PREFIX} macOS rejected the installer package (exit ${assessment.code}):\n${assessment.stdout}${assessment.stderr}`);
			throw new Error(localize('appleContainerInstaller.assessment', "macOS did not accept the downloaded installer package of Apple container as notarized software. It was not installed."));
		}
	}

	private async _getMacOSVersion(): Promise<string | undefined> {
		try {
			const result = await this._runCommand('/usr/bin/sw_vers', ['-productVersion'], CancellationToken.None);
			return result.code === 0 && result.stdout.trim() || undefined;
		} catch (error) {
			this._logService.warn(`${LOG_PREFIX} Could not read the macOS version`, getErrorMessage(error));
			return undefined;
		}
	}

	/** Whether this Mac has Apple silicon, also when VS Code runs translated by Rosetta. */
	private async _isAppleSilicon(): Promise<boolean> {
		if (process.arch === 'arm64') {
			return true;
		}
		try {
			const result = await this._runCommand('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], CancellationToken.None);
			return result.code === 0 && result.stdout.trim() === '1';
		} catch {
			return false;
		}
	}

	/** The `container` CLI that Dev Containers use, see `DevContainerAgentHostService._resolveEngineExecutable`, and its version. */
	private async _getInstalledCli(): Promise<{ readonly executable: string; readonly version?: string } | undefined> {
		const executable = await this._findContainerExecutable();
		if (!executable) {
			return undefined;
		}
		try {
			const result = await this._runCommand(executable, ['--version'], CancellationToken.None);
			return { executable, version: result.code === 0 ? parseAppleContainerVersion(result.stdout) : undefined };
		} catch (error) {
			this._logService.warn(`${LOG_PREFIX} Could not read the version of ${executable}`, getErrorMessage(error));
			return { executable };
		}
	}

	/** Finds the CLI in the user's shell environment, as Dev Containers do. */
	protected async _findContainerExecutable(): Promise<string | undefined> {
		let environment = process.env;
		try {
			environment = { ...process.env, ...await getResolvedShellEnv(this._configurationService, this._logService, { ...this._environmentService.args, 'force-user-env': true }, process.env) };
		} catch (error) {
			this._logService.warn(`${LOG_PREFIX} Could not resolve the shell environment`, getErrorMessage(error));
		}
		return findContainerExecutable(environment);
	}

	/** The major version of Darwin, on macOS. */
	protected _getDarwinVersion(): number | undefined {
		return process.platform === 'darwin' ? parseInt(release(), 10) : undefined;
	}

	protected _runCommand(command: string, args: readonly string[], token: CancellationToken): Promise<ICommandResult> {
		return runCommand(command, args, token);
	}

	private async _removeFolder(folder: string): Promise<void> {
		try {
			await rm(folder, { recursive: true, force: true });
		} catch (error) {
			this._logService.warn(`${LOG_PREFIX} Could not remove the downloaded installer package`, getErrorMessage(error));
		}
	}

	override dispose(): void {
		for (const tokenSource of this._installs.values()) {
			tokenSource.cancel();
		}
		super.dispose();
	}
}

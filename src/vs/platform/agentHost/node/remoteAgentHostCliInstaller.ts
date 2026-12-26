/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../base/common/async.js';
import { streamToBuffer, type VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../base/common/errors.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { IRequestContext } from '../../../base/parts/request/common/request.js';
import { ILogService } from '../../log/common/log.js';
import { IRequestService, isSuccess } from '../../request/common/request.js';
import { buildInstallRemoteCliFromCacheCommand } from './remoteAgentHostCliCache.js';
import {
	buildCLIDownloadUrl,
	buildCleanupOldCLIsCommand,
	buildDownloadCommand,
	buildFindFallbackCLICommand,
	getRemoteCLIBin,
	getRemoteCLIInstallRoot,
	isValidFallbackCLIPath,
	ISshExec,
	shellEscape,
} from './sshRemoteAgentHostHelpers.js';

/**
 * Downloads the CLI archive on this computer and uploads it to the remote, for when the remote cannot download it,
 * e.g., because it has neither `curl` nor `wget`, or no network access.
 */
export interface IRemoteAgentHostCliArchiveFallback {
	readonly download: (url: string) => Promise<VSBuffer>;
	/** Writes the archive to a path on the remote, a shell word such as `~/.vscode-server/.cli-install-<id>/archive.tar.gz`. */
	readonly upload: (path: string, archive: VSBuffer) => Promise<void>;
}

export interface IRemoteAgentHostCliInstallOptions {
	readonly serverDataFolderName: string;
	readonly quality: string;
	readonly commit: string | undefined;
	readonly reportInstalling: () => void;
	readonly logService: ILogService;
	readonly logPrefix?: string;
	readonly cliCacheDir?: string;
	/** Executes commands that may need network access to install or update the CLI. */
	readonly downloadExec?: ISshExec;
	readonly reportCacheStatus?: (message: string) => void;
	/** Used when downloading the CLI of a commit on the remote fails. */
	readonly archiveFallback?: IRemoteAgentHostCliArchiveFallback;
}

/**
 * Which step of installing the CLI of a commit failed, for telemetry: preparing its directory, downloading it on the
 * remote, downloading it on this computer or uploading it, see {@link IRemoteAgentHostCliArchiveFallback}, extracting
 * it, or running it.
 */
export type RemoteAgentHostCliInstallStep = 'prepare' | 'download' | 'localDownload' | 'upload' | 'extract' | 'verify';

const failedInstallSteps = new WeakMap<object, RemoteAgentHostCliInstallStep>();

/** The step that an error of {@link ensureRemoteAgentHostCliInstalled} failed in, if known. */
export function getRemoteAgentHostCliInstallStep(error: unknown): RemoteAgentHostCliInstallStep | undefined {
	return typeof error === 'object' && error !== null ? failedInstallSteps.get(error) : undefined;
}

async function runInstallStep<T>(step: RemoteAgentHostCliInstallStep, run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (typeof error === 'object' && error !== null && !failedInstallSteps.has(error)) {
			failedInstallSteps.set(error, step);
		}
		throw error;
	}
}

/** The resolved CLI path and whether this invocation installed it. */
export interface IRemoteAgentHostCliInstallResult {
	readonly cliBin: string;
	readonly installed: boolean;
	/** The `--version` output of a fallback CLI, which is not built from the client's commit. */
	readonly fallbackVersion?: string;
}

/**
 * Ensure that a VS Code CLI suitable for launching an Agent Host is installed
 * on a remote execution target.
 */
export async function ensureRemoteAgentHostCliInstalled(
	exec: ISshExec,
	platform: { readonly os: string; readonly arch: string },
	options: IRemoteAgentHostCliInstallOptions,
): Promise<IRemoteAgentHostCliInstallResult> {
	return options.commit
		? ensurePinnedCliInstalled(exec, platform, options, options.commit)
		: ensureLooseCliInstalled(exec, platform, options);
}

async function ensurePinnedCliInstalled(
	exec: ISshExec,
	platform: { readonly os: string; readonly arch: string },
	options: IRemoteAgentHostCliInstallOptions,
	commit: string,
): Promise<IRemoteAgentHostCliInstallResult> {
	const cliBin = getRemoteCLIBin(options.serverDataFolderName, options.quality, commit);
	const installRoot = getRemoteCLIInstallRoot(options.serverDataFolderName);
	const logPrefix = options.logPrefix ?? '[RemoteAgentHostCliInstaller]';
	const { code: existsCode } = await exec(`test -x ${cliBin}`, { ignoreExitCode: true });
	if (existsCode === 0) {
		options.logService.info(`${logPrefix} Reusing remote CLI at ${cliBin}`);
		const { code: touchCode } = await exec(`touch -- ${cliBin}`, { ignoreExitCode: true });
		if (touchCode === 0) {
			await exec(buildCleanupOldCLIsCommand(options.serverDataFolderName, options.quality), { ignoreExitCode: true });
		} else {
			options.logService.warn(`${logPrefix} Skipping CLI retention cleanup: touch exited ${touchCode}`);
		}
		return { cliBin, installed: false };
	}

	options.reportInstalling();
	const url = buildCLIDownloadUrl(platform.os, platform.arch, options.quality, commit);

	try {
		let installedFromCache = false;
		if (options.cliCacheDir) {
			try {
				await exec(buildInstallRemoteCliFromCacheCommand(options.cliCacheDir, options.serverDataFolderName, options.quality, commit, url));
				installedFromCache = true;
				const message = `Installed private CLI copy from shared cache at ${options.cliCacheDir}`;
				options.logService.info(`${logPrefix} ${message}`);
				options.reportCacheStatus?.(message);
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				const message = `Shared CLI cache unavailable; downloading a private copy: ${error instanceof Error ? error.message : String(error)}`;
				options.logService.warn(`${logPrefix} ${message}`);
				options.reportCacheStatus?.(message);
			}
		}
		if (!installedFromCache) {
			await installPrivateCli(exec, options, url, cliBin, installRoot, logPrefix);
		}
		await runInstallStep('verify', async () => {
			const { code: versionCode } = await exec(`${cliBin} --version`, { ignoreExitCode: true });
			if (versionCode !== 0) {
				throw new Error(`CLI at ${cliBin} failed --version check after install (exit code ${versionCode})`);
			}
		});
		options.logService.info(`${logPrefix} Installed remote CLI at ${cliBin}`);
		await exec(buildCleanupOldCLIsCommand(options.serverDataFolderName, options.quality), { ignoreExitCode: true });
		return { cliBin, installed: true };
	} catch (error) {
		if (isCancellationError(error)) {
			throw error;
		}
		const message = error instanceof Error ? error.message : String(error);
		options.logService.warn(`${logPrefix} Could not install matching CLI for commit ${commit}: ${message}. Looking for a fallback CLI...`);
		const fallback = await findFallbackCli(exec, options);
		if (fallback) {
			options.logService.warn(`${logPrefix} Using fallback CLI at ${fallback.cliBin} (${fallback.version}, does not match desktop commit ${commit}).`);
			return { cliBin: fallback.cliBin, installed: false, fallbackVersion: fallback.version };
		}
		throw error;
	}
}

/**
 * Installs a private copy of the CLI of a commit: downloads its archive on the remote with `curl` or `wget`, or with
 * {@link IRemoteAgentHostCliInstallOptions.archiveFallback} when that fails, then extracts it.
 */
async function installPrivateCli(exec: ISshExec, options: IRemoteAgentHostCliInstallOptions, url: string, cliBin: string, installRoot: string, logPrefix: string): Promise<void> {
	// The install root stays unquoted, since it starts with `~`.
	const tmpdir = `${installRoot}/.cli-install-${generateUuid()}`;
	const archive = `${tmpdir}/archive.tar.gz`;
	// Owner-only, like `mktemp -d`, so others cannot replace the archive or executable before it runs.
	await runInstallStep('prepare', () => exec(`mkdir -p ${installRoot} && mkdir -m 700 ${tmpdir}`));
	try {
		try {
			await runInstallStep('download', () => exec(buildDownloadCommand(url, archive)));
		} catch (error) {
			if (isCancellationError(error) || !options.archiveFallback) {
				throw error;
			}
			options.logService.warn(`${logPrefix} Could not download the CLI on the remote, downloading it locally: ${error instanceof Error ? error.message : String(error)}`);
			const { download, upload } = options.archiveFallback;
			const content = await runInstallStep('localDownload', () => download(url));
			await runInstallStep('upload', () => upload(archive, content));
		}
		await runInstallStep('extract', () => exec(`mkdir ${tmpdir}/content && tar xzf ${archive} -C ${tmpdir}/content && mv ${tmpdir}/content/* ${cliBin} && chmod +x ${cliBin}`));
	} finally {
		await exec(`rm -rf ${tmpdir}`, { ignoreExitCode: true }).catch(error => {
			options.logService.warn(`${logPrefix} Could not remove ${tmpdir}: ${error instanceof Error ? error.message : String(error)}`);
		});
	}
}

/** Max time to download the CLI archive on this computer. */
const CLI_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/**
 * Downloads a CLI archive on this computer, e.g., to upload it to a remote that cannot download it, see
 * {@link IRemoteAgentHostCliArchiveFallback}.
 */
export async function downloadRemoteAgentHostCliArchive(requestService: IRequestService, url: string, callSite: string, token: CancellationToken): Promise<VSBuffer> {
	const cts = new CancellationTokenSource(token);
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		cts.cancel();
	}, CLI_DOWNLOAD_TIMEOUT_MS);
	try {
		const context = await requestService.request({ type: 'GET', url, callSite }, cts.token);
		if (!isSuccess(context)) {
			abortResponse(context);
			throw new Error(`HTTP ${context.res.statusCode}`);
		}
		// The request service stops cancelling once headers arrive, so a body that stalls must be aborted here.
		const cancellation = cts.token.onCancellationRequested(() => abortResponse(context));
		try {
			return await raceCancellationError(streamToBuffer(context.stream), cts.token);
		} finally {
			cancellation.dispose();
		}
	} catch (error) {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (timedOut) {
			throw new Error(`timed out after ${CLI_DOWNLOAD_TIMEOUT_MS / 1000}s`);
		}
		throw error;
	} finally {
		clearTimeout(timer);
		cts.dispose();
	}
}

/**
 * Stops reading a response and closes it. Destroying the body stream alone
 * leaves Node's underlying response downloading, so it is destroyed too.
 */
function abortResponse(context: IRequestContext): void {
	context.stream.destroy();
	const response: IRequestContext['res'] & { readonly destroy?: () => void } = context.res;
	response.destroy?.();
}

async function ensureLooseCliInstalled(
	exec: ISshExec,
	platform: { readonly os: string; readonly arch: string },
	options: IRemoteAgentHostCliInstallOptions,
): Promise<IRemoteAgentHostCliInstallResult> {
	const cliBin = getRemoteCLIBin(options.serverDataFolderName, options.quality);
	const installRoot = getRemoteCLIInstallRoot(options.serverDataFolderName);
	const logPrefix = options.logPrefix ?? '[RemoteAgentHostCliInstaller]';
	options.logService.warn(`${logPrefix} Desktop has no product commit; falling back to non-pinned CLI install at ${cliBin}.`);

	const downloadExec = options.downloadExec ?? exec;
	const updateExitCodeMarker = '__vscode_cli_update_exit_code__:';
	const { code, stdout } = await downloadExec(`${cliBin} --version && (${cliBin} update; update_code=$?; echo ${updateExitCodeMarker}$update_code; true)`, { ignoreExitCode: true });
	if (code === 0) {
		const updateExitCodeLine = stdout.split('\n').find(line => line.startsWith(updateExitCodeMarker));
		const updateExitCode = updateExitCodeLine === undefined ? undefined : Number.parseInt(updateExitCodeLine.slice(updateExitCodeMarker.length), 10);
		if (updateExitCode !== undefined && updateExitCode !== 0) {
			options.logService.warn(`${logPrefix} Could not refresh the dev-build remote CLI at ${cliBin}; reusing the existing executable: update exited ${updateExitCode}`);
		}
		options.logService.info(`${logPrefix} Reusing remote CLI at ${cliBin} (dev build, latest-version refresh attempted)`);
		return { cliBin, installed: false };
	}

	options.reportInstalling();
	const url = buildCLIDownloadUrl(platform.os, platform.arch, options.quality);
	await downloadExec([
		`mkdir -p ${installRoot}`,
		`curl -fsSL ${shellEscape(url)} | tar xz -C ${installRoot}`,
		`chmod +x ${cliBin}`,
	].join(' && '));
	options.logService.info(`${logPrefix} Installed remote CLI at ${cliBin}`);
	return { cliBin, installed: true };
}

async function findFallbackCli(exec: ISshExec, options: IRemoteAgentHostCliInstallOptions): Promise<{ readonly cliBin: string; readonly version: string } | undefined> {
	const logPrefix = options.logPrefix ?? '[RemoteAgentHostCliInstaller]';
	const { stdout } = await exec(buildFindFallbackCLICommand(options.serverDataFolderName, options.quality), { ignoreExitCode: true });
	const rawCandidates = stdout.split('\n').map(candidate => candidate.trim()).filter(candidate => candidate.length > 0);
	for (const candidate of rawCandidates) {
		if (!isValidFallbackCLIPath(candidate, options.serverDataFolderName, options.quality)) {
			options.logService.info(`${logPrefix} Ignoring fallback CLI candidate with unexpected path shape: ${candidate}`);
			continue;
		}
		const { code, stdout: version } = await exec(`${candidate} --version`, { ignoreExitCode: true });
		if (code === 0) {
			return { cliBin: candidate, version: version.trim() };
		}
		options.logService.info(`${logPrefix} Fallback CLI candidate ${candidate} failed --version check (exit ${code}).`);
	}
	return undefined;
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn, spawnSync, SpawnSyncReturns } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import { test } from 'mocha';
import fetch, { Response } from 'node-fetch';
import os from 'os';
import path from 'path';
import { Browser, chromium, ElectronApplication, Page, webkit } from 'playwright';
import { Capability, detectCapabilities } from './detectors.js';

/**
 * Response from https://update.code.visualstudio.com/api/versions/commit:<commit>/<target>/<quality>
 */
interface ITargetMetadata {
	url: string;
	name: string;
	version: string;
	productVersion: string;
	hash: string;
	timestamp: number;
	sha256hash: string;
	supportsFastUpdate: boolean;
}

/**
 * Maps a sanity test target to the build pipeline artifact that carries it, for `--artifacts-dir`
 * runs against builds that were never published. An unmapped target fails loudly rather than
 * silently falling back to the update service.
 */
const targetArtifacts: Readonly<Record<string, string>> = {
	'cli-alpine-arm64': 'vscode_cli_alpine_arm64_cli',
	'cli-alpine-x64': 'vscode_cli_alpine_x64_cli',
	'cli-darwin-arm64': 'vscode_cli_darwin_arm64_cli',
	'cli-darwin-x64': 'vscode_cli_darwin_x64_cli',
	'cli-linux-arm64': 'vscode_cli_linux_arm64_cli',
	'cli-linux-armhf': 'vscode_cli_linux_armhf_cli',
	'cli-linux-x64': 'vscode_cli_linux_x64_cli',
	'cli-win32-arm64': 'vscode_cli_win32_arm64_cli',
	'cli-win32-x64': 'vscode_cli_win32_x64_cli',
	'darwin': 'vscode_client_darwin_x64_archive',
	'darwin-arm64': 'vscode_client_darwin_arm64_archive',
	'darwin-arm64-dmg': 'vscode_client_darwin_arm64_dmg',
	'darwin-universal': 'vscode_client_darwin_universal_archive',
	'darwin-universal-dmg': 'vscode_client_darwin_universal_dmg',
	'darwin-x64-dmg': 'vscode_client_darwin_x64_dmg',
	'linux-arm64': 'vscode_client_linux_arm64_archive-unsigned',
	'linux-armhf': 'vscode_client_linux_armhf_archive-unsigned',
	'linux-deb-arm64': 'vscode_client_linux_arm64_deb-package',
	'linux-deb-armhf': 'vscode_client_linux_armhf_deb-package',
	'linux-deb-x64': 'vscode_client_linux_x64_deb-package',
	'linux-rpm-arm64': 'vscode_client_linux_arm64_rpm-package',
	'linux-rpm-armhf': 'vscode_client_linux_armhf_rpm-package',
	'linux-rpm-x64': 'vscode_client_linux_x64_rpm-package',
	'linux-snap-arm64': 'vscode_client_linux_arm64_snap',
	'linux-snap-x64': 'vscode_client_linux_x64_snap',
	'linux-x64': 'vscode_client_linux_x64_archive-unsigned',
	'server-alpine-arm64': 'vscode_server_alpine_arm64_archive-unsigned',
	'server-alpine-arm64-web': 'vscode_web_alpine_arm64_archive-unsigned',
	'server-darwin': 'vscode_server_darwin_x64_archive',
	'server-darwin-arm64': 'vscode_server_darwin_arm64_archive',
	'server-darwin-arm64-web': 'vscode_web_darwin_arm64_archive',
	'server-darwin-web': 'vscode_web_darwin_x64_archive',
	'server-linux-alpine': 'vscode_server_linux_alpine_archive-unsigned',
	'server-linux-alpine-web': 'vscode_web_linux_alpine_archive-unsigned',
	'server-linux-arm64': 'vscode_server_linux_arm64_archive-unsigned',
	'server-linux-arm64-web': 'vscode_web_linux_arm64_archive-unsigned',
	'server-linux-x64': 'vscode_server_linux_x64_archive-unsigned',
	'server-linux-x64-web': 'vscode_web_linux_x64_archive-unsigned',
	'server-win32-arm64': 'vscode_server_win32_arm64_archive',
	'server-win32-arm64-web': 'vscode_web_win32_arm64_archive',
	'server-win32-x64': 'vscode_server_win32_x64_archive',
	'server-win32-x64-web': 'vscode_web_win32_x64_archive',
	'win32-arm64': 'vscode_client_win32_arm64_setup',
	'win32-arm64-archive': 'vscode_client_win32_arm64_archive',
	'win32-arm64-user': 'vscode_client_win32_arm64_user-setup',
	'win32-x64': 'vscode_client_win32_x64_setup',
	'win32-x64-archive': 'vscode_client_win32_x64_archive',
	'win32-x64-user': 'vscode_client_win32_x64_user-setup',
};

/**
 * The VS Code process logs that {@link TestContext.captureLogs} copies, most useful first. Extension
 * output logs are left out, since they are not needed to diagnose the workbench and may contain
 * more varied content.
 */
const capturedLogNames: readonly string[] = [
	'main.log',
	'sharedprocess.log',
	'renderer.log',
	'exthost.log',
	'ptyhost.log',
	'agenthost.log',
	'network-shared.log',
	'network.log',
];

const capturedLogRanks: ReadonlyMap<string, number> = new Map(capturedLogNames.map((name, rank) => [name, rank]));

/** How much of each captured log file {@link TestContext.captureLogs} keeps, from its end. */
const maxCapturedLogFileBytes = 2 * 1024 * 1024;

/** How many bytes of logs {@link TestContext.captureLogs} copies at most per capture. */
const maxCapturedLogBytes = 10 * 1024 * 1024;

/** The experiment service (ExP) that assigns treatments to the workbench. */
const experimentsUrlPattern = /^https:\/\/[^/]*exp-tas\.com\//i;

/**
 * Provides context and utilities for VS Code sanity tests.
 */
export class TestContext {
	private static readonly authenticodeInclude = /^.+\.(exe|dll|sys|cab|cat|msi|jar|ocx|ps1|psm1|psd1|ps1xml|pssc1)$/i;
	private static readonly authenticodeTestCertificate = /Code Sign Test \(DO NOT TRUST\)/i;
	private static readonly versionInfoInclude = /^.+\.(exe|dll|node|msi)$/i;
	// Electron helpers (dxil/ffmpeg) and Copilot-vendored MSAL runtime DLLs ship VersionInfo that
	// FileVersionInfo cannot resolve to a ProductName (x64: msalruntime.dll, arm64: msalruntime_arm64.dll).
	private static readonly versionInfoFileExclude = /^(dxil\.dll|ffmpeg\.dll|msalruntime(_arm64)?\.dll)$/i;
	private static readonly dpkgLockError = /dpkg frontend lock was locked by another process|unable to acquire the dpkg frontend lock|could not get lock \/var\/lib\/dpkg\/lock-frontend/i;

	private readonly tempDirs = new Set<string>();
	private readonly wslTempDirs = new Set<string>();
	private nextPort = 3010;
	private currentTestName: string | undefined;
	private screenshotCounter = 0;
	private wslVersion: number | undefined;
	private signToolPath: string | undefined;

	public constructor(public readonly options: Readonly<{
		quality: 'stable' | 'insider' | 'exploration';
		commit: string;
		verbose: boolean;
		cleanup: boolean;
		checkSigning: boolean;
		headlessBrowser: boolean;
		downloadOnly: boolean;
		screenshotsDir: string | undefined;
		crashDumpsDir: string | undefined;
		artifactsDir: string | undefined;
		setuidSandbox: boolean;
	}>) {
	}

	/**
	 * Returns true if the current process is running as root.
	 */
	public readonly isRootUser = process.getuid?.() === 0;

	/**
	 * Returns the detected capabilities of the current system.
	 */
	public readonly capabilities = detectCapabilities();

	/**
	 * Returns the OS temp directory with expanded long names on Windows.
	 */
	public readonly osTempDir = (() => {
		let tempDir = fs.realpathSync(os.tmpdir());

		// On Windows, expand short 8.3 file names to long names
		if (os.platform() === 'win32') {
			tempDir = fs.realpathSync.native(tempDir);
		}

		return tempDir;
	})();

	/**
	 * Runs a test only if the required capabilities are present.
	 * @param name The name of the test.
	 * @param require The required capabilities for the test.
	 * @param fn The test function.
	 * @returns The Mocha test object or void if the test is skipped.
	 */
	public test(name: string, require: Capability[], fn: () => Promise<void>): Mocha.Test | void {
		if (!this.options.downloadOnly && require.some(o => !this.capabilities.has(o))) {
			return;
		}

		const self = this;
		return test(name, async function () {
			self.currentTestName = name;
			self.screenshotCounter = 0;
			self.log(`Starting test: ${name}`);

			const homeDir = os.homedir();
			process.chdir(homeDir);
			self.log(`Changed working directory to: ${homeDir}`);

			try {
				await fn();

			} catch (error) {
				self.log(`Test failed with error: ${error instanceof Error ? error.message : String(error)}`);
				throw error;

			} finally {
				self.currentTestName = undefined;

				process.chdir(homeDir);
				self.log(`Changed working directory to: ${homeDir}`);

				if (self.options.cleanup) {
					self.cleanup();
				}

				self.log(`Finished test: ${name}`);
			}
		});
	}

	/**
	 * The console outputs collected during the current test.
	 */
	public consoleOutputs: string[] = [];

	/**
	 * Logs a message with a timestamp.
	 */
	public log(message: string) {
		const line = `[${new Date().toISOString()}] ${message}`;
		this.consoleOutputs.push(line);
		if (this.options.verbose) {
			console.log(line);
		}
	}

	/**
	 * Logs an error message and throws an Error.
	 */
	public error(message: string): never {
		const line = `[${new Date().toISOString()}] ERROR: ${message}`;
		this.consoleOutputs.push(line);
		console.error(`##vso[task.logissue type=error]${line}`);
		throw new Error(message);
	}

	/**
	 * Logs a warning message with a timestamp.
	 */
	public warn(message: string) {
		const line = `[${new Date().toISOString()}] WARNING: ${message}`;
		this.consoleOutputs.push(line);
		console.warn(`##vso[task.logissue type=warning]${line}`);
	}

	/**
	 * Returns a promise that resolves after the specified delay in milliseconds.
	 * @param delay The delay in milliseconds to wait before resolving the promise.
	 */
	private timeout(delay: number) {
		return new Promise(resolve => setTimeout(resolve, delay));
	}

	/**
	 * Creates a new temporary directory and returns its path.
	 */
	public createTempDir(): string {
		const tempDir = fs.mkdtempSync(path.join(this.osTempDir, 'vscode-sanity'));
		this.log(`Created temp directory: ${tempDir}`);
		this.tempDirs.add(tempDir);
		return tempDir;
	}

	/**
	 * Creates a new temporary directory in WSL and returns its path.
	 */
	public createWslTempDir(): string {
		const tempDir = `/tmp/vscode-sanity-${Date.now()}-${Math.random().toString(36).slice(2)}`;
		this.log(`Creating WSL temp directory: ${tempDir}`);
		this.runNoErrors('wsl', 'mkdir', '-p', tempDir);
		this.wslTempDirs.add(tempDir);
		return tempDir;
	}

	/**
	 * Deletes a directory in WSL.
	 * @param dir The WSL directory path to delete.
	 */
	public deleteWslDir(dir: string): void {
		this.log(`Deleting WSL directory: ${dir}`);
		this.runNoErrors('wsl', 'rm', '-rf', dir);
	}

	/**
	 * Converts a Windows path to a WSL path.
	 * @param windowsPath The Windows path to convert (e.g., 'C:\Users\test').
	 * @returns The WSL path (e.g., '/mnt/c/Users/test').
	 */
	public toWslPath(windowsPath: string): string {
		return windowsPath
			.replace(/^([A-Za-z]):/, (_, drive) => `/mnt/${drive.toLowerCase()}`)
			.replaceAll('\\', '/');
	}

	/**
	 * Returns the name of the default WSL distribution.
	 * @returns The default WSL distribution name (e.g., 'Ubuntu').
	 */
	public getDefaultWslDistro(): string {
		const result = this.runNoErrors('wsl', '--list', '--quiet');
		const distro = result.stdout.trim().split('\n')[0].replace(/\0/g, '').trim();
		if (!distro) {
			this.error('No WSL distribution found');
		}
		this.log(`Default WSL distribution: ${distro}`);
		return distro;
	}

	/**
	 * Returns the WSL version of the Ubuntu distribution, or undefined if not found.
	 */
	public getUbuntuWslVersion(): number | undefined {
		if (this.wslVersion !== undefined) {
			return this.wslVersion;
		}

		const result = this.runNoErrors('wsl', '--list', '--verbose');
		for (const rawLine of result.stdout.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || /^NAME\s+STATE\s+VERSION$/i.test(line)) {
				continue;
			}

			const normalizedLine = line.replace(/^\*\s*/, '');
			const columns = normalizedLine.split(/\s+/);
			if (columns.length < 3 || columns[0] !== 'Ubuntu') {
				continue;
			}

			const version = Number(columns[columns.length - 1]);
			if (!Number.isNaN(version)) {
				this.wslVersion = version;
				return this.wslVersion;
			}
		}

		return undefined;
	}

	/**
	 * Ensures that the directory for the specified file path exists.
	 */
	public ensureDirExists(filePath: string) {
		const dir = path.dirname(filePath);
		if (!fs.existsSync(dir)) {
			fs.mkdirSync(dir, { recursive: true });
		}
	}

	/**
	 * Cleans up all temporary directories created during the test run.
	 */
	public cleanup() {
		for (const dir of this.tempDirs) {
			this.log(`Deleting temp directory: ${dir}`);
			try {
				fs.rmSync(dir, { recursive: true, force: true });
				this.log(`Deleted temp directory: ${dir}`);
			} catch (error) {
				this.warn(`Failed to delete temp directory: ${dir}: ${error}`);
			}
		}
		this.tempDirs.clear();

		for (const dir of this.wslTempDirs) {
			try {
				this.deleteWslDir(dir);
			} catch (error) {
				this.warn(`Failed to delete WSL temp directory: ${dir}: ${error}`);
			}
		}
		this.wslTempDirs.clear();
	}

	/**
	 * Fetches a URL and ensures there are no errors.
	 * @param url The URL to fetch.
	 * @returns The fetch Response object.
	 */
	public async fetchNoErrors(url: string): Promise<Response & { body: NodeJS.ReadableStream }> {
		const maxRetries = 5;
		let lastError: Error | undefined;

		for (let attempt = 0; attempt < maxRetries; attempt++) {
			if (attempt > 0) {
				const delay = Math.pow(2, attempt - 1) * 1000;
				this.warn(`Retrying fetch (attempt ${attempt + 1}/${maxRetries}) after ${delay}ms`);
				await this.timeout(delay);
			}

			try {
				const response = await fetch(url);
				if (!response.ok) {
					lastError = new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
					continue;
				}

				if (response.body === null) {
					lastError = new Error(`Response body is null for ${url}`);
					continue;
				}

				return response as Response & { body: NodeJS.ReadableStream };
			} catch (error) {
				lastError = error instanceof Error ? error : new Error(String(error));
				this.warn(`Fetch attempt ${attempt + 1} failed: ${lastError.message}`);
			}
		}

		this.error(`Failed to fetch ${url} after ${maxRetries} attempts: ${lastError?.message}`);
	}

	/**
	 * Fetches metadata for a specific VS Code release target.
	 * @param target The target platform (e.g., 'cli-linux-x64').
	 * @returns The target metadata.
	 */
	public async fetchMetadata(target: string): Promise<ITargetMetadata> {
		const url = `https://update.code.visualstudio.com/api/versions/commit:${this.options.commit}/${target}/${this.options.quality}`;

		this.log(`Fetching metadata for ${target} from ${url}`);
		const response = await this.fetchNoErrors(url);

		const result = await response.json() as ITargetMetadata;
		if (result.url === undefined || result.sha256hash === undefined) {
			this.error(`Invalid metadata response for ${target}: ${JSON.stringify(result)}`);
		}

		this.log(`Fetched metadata for ${target}: ${JSON.stringify(result)}`);
		return result;
	}

	/**
	 * Downloads installer for specified VS Code release target.
	 * @param target The target platform (e.g., 'cli-linux-x64').
	 * @returns The path to the downloaded file.
	 */
	public async downloadTarget(target: string): Promise<string> {
		if (this.options.artifactsDir) {
			return this.resolveArtifact(target);
		}

		const { url, sha256hash } = await this.fetchMetadata(target);
		const filePath = path.join(this.createTempDir(), path.basename(url));

		// `run` is synchronous, so a stalled download blocks the event loop and the mocha timeout cannot fire until
		// it ends. Abort transfers that stay below 1 MB/s for 60 s (healthy CDN downloads average 3+ MB/s) so that
		// curl retries them on a new connection.
		this.log(`Downloading ${url} to ${filePath}`);
		this.runNoErrors('curl', '-fSL', '--connect-timeout', '30', '--speed-limit', '1048576', '--speed-time', '60', '--retry', '5', '--retry-delay', '2', '--retry-all-errors', '-o', filePath, url);
		this.log(`Downloaded ${url} to ${filePath}`);

		this.validateSha256Hash(filePath, sha256hash);
		return filePath;
	}

	/**
	 * Resolves a target from a directory of downloaded build pipeline artifacts, laid out as
	 * `<artifacts-dir>/<artifact-name>/<file>`. There is no update service metadata for these
	 * builds, so the SHA-256 check is skipped.
	 * @param target The target platform (e.g., 'cli-linux-x64').
	 * @returns The path to the artifact file.
	 */
	private resolveArtifact(target: string): string {
		const artifact = targetArtifacts[target];
		if (!artifact) {
			this.error(`No pipeline artifact is mapped for target ${target}. Add it to 'targetArtifacts', or exclude the test from this run.`);
		}

		const artifactDir = path.join(this.options.artifactsDir!, artifact);
		if (!fs.existsSync(artifactDir)) {
			this.error(`Artifact ${artifact} for target ${target} was not downloaded to ${artifactDir}`);
		}

		const files: string[] = [];
		this.collectFiles(artifactDir, files, true);
		if (files.length !== 1) {
			this.error(`Expected exactly one file in artifact ${artifact}, found ${files.length}: ${files.join(', ')}`);
		}

		this.log(`Resolved target ${target} to ${files[0]} from artifact ${artifact}`);
		return files[0];
	}

	/**
	 * Collects all files from the specified directory recursively.
	 */
	private collectFiles(dir: string, files: string[], skipInjectedManifest = false): void {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const filePath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (!skipInjectedManifest || entry.name !== '_manifest') {
					this.collectFiles(filePath, files, skipInjectedManifest);
				}
			} else {
				files.push(filePath);
			}
		}
	}

	/**
	 * Validates the SHA-256 hash of a file.
	 * @param filePath The path to the file to validate.
	 * @param expectedHash The expected SHA-256 hash in hexadecimal format.
	 */
	public validateSha256Hash(filePath: string, expectedHash: string) {
		this.log(`Validating SHA256 hash for ${filePath}`);

		const buffer = fs.readFileSync(filePath);
		const hash = createHash('sha256').update(buffer).digest('hex');

		if (hash !== expectedHash) {
			this.error(`Hash mismatch for ${filePath}: expected ${expectedHash}, got ${hash}`);
		}
	}

	/**
	 * Validates every Authenticode signature of a Windows executable.
	 * @param filePath The path to the file to validate.
	 */
	public validateAuthenticodeSignature(filePath: string) {
		if (!this.options.checkSigning || !this.capabilities.has('windows')) {
			this.log(`Skipping Authenticode signature validation for ${filePath} (signing checks disabled)`);
			return;
		}

		this.log(`Validating Authenticode signature for ${filePath}`);
		let signToolPath = this.signToolPath;
		if (!signToolPath) {
			const architectures = process.arch === 'arm64' ? ['arm64', 'x64'] : ['x64'];
			const command = `
				$signTool = (Get-Command signtool.exe -ErrorAction SilentlyContinue).Source
				if (-not $signTool) {
					$sdkRoot = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Windows Kits\\10\\bin'
					foreach ($architecture in @(${architectures.map(architecture => `'${architecture}'`).join(', ')})) {
						$signTool = Get-ChildItem (Join-Path $sdkRoot "*\\$architecture\\signtool.exe") -ErrorAction SilentlyContinue |
							Sort-Object FullName -Descending |
							Select-Object -First 1 -ExpandProperty FullName
						if ($signTool) {
							break
						}
					}
				}
				if (-not $signTool) {
					throw 'Unable to locate signtool.exe'
				}
				$signTool
			`;
			signToolPath = this.runNoErrors('powershell', '-NoProfile', '-Command', command).stdout.trim();
			this.signToolPath = signToolPath;
		}

		const result = this.run(signToolPath, 'verify', '/pa', '/all', '/v', filePath);
		if (result.error !== undefined) {
			this.error(`Failed to validate Authenticode signatures for ${filePath}: ${result.error.message}`);
		}
		const details = `${result.stdout}\n${result.stderr}`.trim();
		if (TestContext.authenticodeTestCertificate.test(details)) {
			this.error(`Authenticode signature uses a test certificate for ${filePath}`);
		}
		if (result.status !== 0) {
			this.error(`Not all Authenticode signatures are valid for ${filePath}${details ? `:\n${details}` : ''}`);
		}

		this.log(`All Authenticode signatures are valid for ${filePath}`);
	}

	/**
	 * Collects all files matching the Authenticode include pattern from the specified directory recursively.
	 */
	private collectAuthenticodeFiles(dir: string, files: string[]): void {
		const entries = fs.readdirSync(dir, { withFileTypes: true });
		for (const entry of entries) {
			const filePath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				this.collectAuthenticodeFiles(filePath, files);
			} else if (TestContext.authenticodeInclude.test(entry.name)) {
				files.push(filePath);
			}
		}
	}

	/**
	 * Validates Authenticode signatures for all executable files in the specified directory.
	 * @param dir The directory to scan for executable files.
	 */
	public validateAllAuthenticodeSignatures(dir: string) {
		if (!this.options.checkSigning || !this.capabilities.has('windows')) {
			this.log(`Skipping Authenticode signature validation for ${dir} (signing checks disabled)`);
			return;
		}

		const files: string[] = [];
		this.collectAuthenticodeFiles(dir, files);
		this.log(`Found ${files.length} file(s) to validate Authenticode signatures`);
		for (const file of files) {
			this.validateAuthenticodeSignature(file);
		}
	}

	/**
	 * Collects all files matching the VersionInfo include pattern from the specified directory recursively.
	 */
	private collectVersionInfoFiles(dir: string, files: string[]): void {
		const entries = fs.readdirSync(dir, { withFileTypes: true });
		for (const entry of entries) {
			const filePath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				this.collectVersionInfoFiles(filePath, files);
			} else if (TestContext.versionInfoInclude.test(entry.name)) {
				if (TestContext.versionInfoFileExclude.test(entry.name)) {
					this.log(`Skipping excluded file from VersionInfo validation: ${filePath}`);
				} else {
					files.push(filePath);
				}
			}
		}
	}

	/**
	 * Validates that a Windows binary has a non-empty ProductName in VersionInfo.
	 * @param filePath The path to the file to validate.
	 */
	public validateVersionInfo(filePath: string) {
		if (!this.options.checkSigning || !this.capabilities.has('windows')) {
			this.log(`Skipping VersionInfo validation for ${filePath} (signing checks disabled)`);
			return;
		}

		this.log(`Validating VersionInfo for ${filePath}`);
		this.validateVersionInfoForFiles([filePath]);
	}

	/**
	 * Validates VersionInfo ProductName for the specified list of files in a single PowerShell call.
	 */
	private validateVersionInfoForFiles(files: string[]): void {
		if (files.length === 0) {
			return;
		}

		const fileList = files.map(file => `"${file}"`).join(',');
		const command = `@(${fileList}) | ForEach-Object { $vi = (Get-Item $_).VersionInfo; "$($_.ToString())|$($vi.ProductName)" }`;
		const result = this.runNoErrors('powershell', '-NoProfile', '-Command', command);

		const invalid: string[] = [];
		for (const line of result.stdout.trim().split('\n')) {
			const [, filePath, productName] = /^(.+)\|(.*)$/.exec(line.trim()) ?? [];
			if (filePath) {
				if (productName && productName.trim().length > 0) {
					this.log(`VersionInfo ProductName is set for ${filePath}: ${productName.trim()}`);
				} else {
					invalid.push(filePath);
				}
			}
		}

		if (invalid.length > 0) {
			this.error(`VersionInfo ProductName is missing or empty for:\n${invalid.join('\n')}`);
		}
	}

	/**
	 * Validates that all .exe, .dll, .node and .msi binaries in the specified directory have a non-empty ProductName in VersionInfo.
	 * @param dir The directory to scan for binary files.
	 */
	public validateAllVersionInfo(dir: string) {
		if (!this.options.checkSigning || !this.capabilities.has('windows')) {
			this.log(`Skipping VersionInfo validation for ${dir} (signing checks disabled)`);
			return;
		}

		const files: string[] = [];
		this.collectVersionInfoFiles(dir, files);
		this.log(`Found ${files.length} file(s) to validate VersionInfo`);
		this.validateVersionInfoForFiles(files);
	}

	/**
	 * Validates the codesign signature of a macOS binary or app bundle.
	 * @param filePath The path to the file or app bundle to validate.
	 */
	public validateCodesignSignature(filePath: string) {
		if (!this.options.checkSigning || !this.capabilities.has('darwin')) {
			this.log(`Skipping codesign signature validation for ${filePath} (signing checks disabled)`);
			return;
		}

		this.log(`Validating codesign signature for ${filePath}`);

		const result = this.run('codesign', '--verify', '--deep', '--strict', '--verbose=2', filePath);
		if (result.error !== undefined) {
			this.error(`Failed to run codesign: ${result.error.message}`);
		}

		if (result.status !== 0) {
			this.error(`Codesign signature is not valid for ${filePath}: ${result.stderr}`);
		}

		this.log(`Validating notarization for ${filePath}`);

		const notaryResult = this.run('spctl', '--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=2', filePath);
		if (notaryResult.error !== undefined) {
			this.error(`Failed to run spctl: ${notaryResult.error.message}`);
		}

		if (notaryResult.status !== 0) {
			// Loose Mach-O files cannot carry a stapled ticket, so Gatekeeper must look the ticket up online and
			// intermittently reports notarized binaries as unnotarized. Confirm such verdicts with Apple's ticket service.
			const ticketCdhash = /source=Unnotarized Developer ID/.test(notaryResult.stderr) ? this.findNotarizationTicket(filePath) : undefined;
			if (!ticketCdhash) {
				this.error(`Notarization is not valid for ${filePath}: ${notaryResult.stderr}`);
			}

			this.warn(`Gatekeeper reported ${filePath} as unnotarized, but Apple's ticket service has its notarization ticket (cdhash ${ticketCdhash})`);
		}
	}

	/**
	 * Checks whether Apple's notarization ticket service, which Gatekeeper queries for files without a stapled
	 * ticket, has a ticket for the SHA-256 code directory hash of the specified file.
	 * @param filePath The path to the signed file.
	 * @returns The code directory hash whose ticket was found, or undefined if no ticket was confirmed.
	 */
	private findNotarizationTicket(filePath: string): string | undefined {
		const signature = this.run('codesign', '--display', '--verbose=4', filePath);
		if (signature.error !== undefined || signature.status !== 0) {
			this.log(`Failed to read the code signature of ${filePath} (exit code ${signature.status}): ${signature.error?.message ?? signature.stderr}`);
			return undefined;
		}

		const details = signature.stderr ?? '';
		const cdhash = (/^CandidateCDHash sha256=([0-9a-f]{40})$/im.exec(details)?.[1]
			?? (/^Hash type=sha256 /m.test(details) ? /^CDHash=([0-9a-f]{40})$/im.exec(details)?.[1] : undefined))?.toLowerCase();
		if (!cdhash) {
			this.log(`Could not determine the SHA-256 code directory hash of ${filePath}: ${signature.stderr}`);
			return undefined;
		}

		const body = JSON.stringify({ records: [{ recordName: `2/2/${cdhash}` }] });
		// curl truncates an --output file before each retry, unlike stdout, so a retried response is never concatenated.
		const responsePath = path.join(this.createTempDir(), 'ticket.json');
		const lookup = this.run(
			'curl', '-fsS', '--retry', '5', '--retry-delay', '2', '--retry-all-errors', '--retry-max-time', '60', '--max-time', '30',
			'-H', 'Content-Type: application/json', '-d', body, '--output', responsePath,
			'https://api.apple-cloudkit.com/database/1/com.apple.gk.ticket-delivery/production/public/records/lookup'
		);
		if (lookup.error !== undefined || lookup.status !== 0) {
			this.log(`Notarization ticket lookup failed for ${cdhash}: ${lookup.error?.message ?? lookup.stderr}`);
			return undefined;
		}

		try {
			const record = JSON.parse(fs.readFileSync(responsePath, 'utf-8')).records?.[0];
			const found = typeof record?.fields?.signedTicket?.value === 'string';
			this.log(`Notarization ticket for ${cdhash}: ${found ? 'found' : record?.serverErrorCode ?? 'missing'}`);
			return found ? cdhash : undefined;
		} catch (error) {
			this.log(`Could not parse notarization ticket lookup for ${cdhash}: ${error}`);
			return undefined;
		}
	}

	/**
	 * Validates codesign signatures for all Mach-O binaries in the specified directory.
	 * @param dir The directory to scan for Mach-O binaries.
	 */
	public validateAllCodesignSignatures(dir: string) {
		if (!this.options.checkSigning || !this.capabilities.has('darwin')) {
			this.log(`Skipping codesign signature validation for ${dir} (signing checks disabled)`);
			return;
		}

		const files = fs.readdirSync(dir, { withFileTypes: true });
		for (const file of files) {
			const filePath = path.join(dir, file.name);
			if (file.isDirectory()) {
				// For .app bundles, validate the bundle itself, not its contents
				if (file.name.endsWith('.app') || file.name.endsWith('.framework')) {
					this.validateCodesignSignature(filePath);
				} else {
					this.validateAllCodesignSignatures(filePath);
				}
			} else if (this.isMachOBinary(filePath)) {
				this.validateCodesignSignature(filePath);
			}
		}
	}

	/**
	 * Checks if a file is a Mach-O binary by examining its magic number.
	 * @param filePath The path to the file to check.
	 * @returns True if the file is a Mach-O binary.
	 */
	private isMachOBinary(filePath: string): boolean {
		try {
			const file = fs.openSync(filePath, 'r');
			const buffer = Buffer.alloc(4);
			fs.readSync(file, buffer, 0, 4, 0);
			fs.closeSync(file);
			const magic = buffer.readUInt32BE(0);
			return magic === 0xFEEDFACE || magic === 0xCEFAEDFE || magic === 0xFEEDFACF ||
				magic === 0xCFFAEDFE || magic === 0xCAFEBABE || magic === 0xBEBAFECA;
		} catch {
			return false;
		}
	}

	/**
	 * Downloads and unpacks the specified VS Code release target.
	 * @param target The target platform (e.g., 'cli-linux-x64').
	 * @returns The path to the unpacked directory.
	 */
	public async downloadAndUnpack(target: string): Promise<string> {
		const filePath = await this.downloadTarget(target);
		return this.unpackArchive(filePath);
	}

	/**
	 * Unpacks a .zip or .tar.gz archive to a temporary directory.
	 * @param archivePath The path to the archive file.
	 * @returns The path to the temporary directory where the archive was unpacked.
	 */
	public unpackArchive(archivePath: string): string {
		const dir = this.createTempDir();

		this.log(`Unpacking ${archivePath} to ${dir}`);
		this.runNoErrors('tar', '-xzf', archivePath, '-C', dir, '--no-same-permissions');
		this.log(`Unpacked ${archivePath} to ${dir}`);

		return dir;
	}

	/**
	 * Mounts a macOS DMG file and returns the mount point.
	 * @param dmgPath The path to the DMG file.
	 * @returns The path to the mounted volume.
	 */
	public mountDmg(dmgPath: string): string {
		this.log(`Mounting DMG ${dmgPath}`);
		const result = this.runNoErrors('hdiutil', 'attach', dmgPath, '-nobrowse', '-readonly');

		// Parse the output to find the mount point (last column of the last line)
		const lines = result.stdout.trim().split('\n');
		const lastLine = lines[lines.length - 1];
		const mountPoint = lastLine.split('\t').pop()?.trim();

		if (!mountPoint || !fs.existsSync(mountPoint)) {
			this.error(`Failed to find mount point for DMG ${dmgPath}`);
		}

		this.log(`Mounted DMG at ${mountPoint}`);
		return mountPoint;
	}

	/**
	 * Unmounts a macOS DMG volume.
	 * @param mountPoint The path to the mounted volume.
	 */
	public unmountDmg(mountPoint: string): void {
		this.log(`Unmounting DMG ${mountPoint}`);
		this.runNoErrors('hdiutil', 'detach', mountPoint);
		this.log(`Unmounted DMG ${mountPoint}`);
	}

	/**
	 * Runs a command synchronously.
	 * @param command The command to run.
	 * @param args Optional arguments for the command.
	 * @returns The result of the spawnSync call.
	 */
	public run(command: string, ...args: string[]): SpawnSyncReturns<string> {
		this.log(`Running command: ${command} ${args.join(' ')}`);
		// A hung synchronous wsl call would block the event loop, so Mocha could never time out the test.
		const timeout = command === 'wsl' ? 5 * 60 * 1000 : undefined;
		return spawnSync(command, args, { encoding: 'utf-8', timeout }) as SpawnSyncReturns<string>;
	}

	/**
	 * Runs a command synchronously and ensures it succeeds.
	 * @param command The command to run.
	 * @param args Optional arguments for the command.
	 * @returns The result of the spawnSync call.
	 */
	public runNoErrors(command: string, ...args: string[]): SpawnSyncReturns<string> {
		const result = this.run(command, ...args);
		if (result.error !== undefined) {
			this.error(`Failed to run command: ${result.error.message}`);
		}

		if (result.status !== 0) {
			this.error(`Command exited with code ${result.status}: ${result.stderr}`);
		}

		return result;
	}

	/**
	 * Runs a command with sudo if not running as root, and ensures it succeeds.
	 * @param command The command to run.
	 * @param args Optional arguments for the command.
	 * @returns The result of the spawnSync call.
	 */
	private runSudoNoErrors(command: string, ...args: string[]): SpawnSyncReturns<string> {
		if (this.isRootUser) {
			return this.runNoErrors(command, ...args);
		} else {
			return this.runNoErrors('sudo', command, ...args);
		}
	}

	/**
	 * Runs a dpkg command with retries if the frontend lock is busy, and ensures it succeeds.
	 */
	private async runDpkgNoErrors(...args: string[]) {
		const command = this.isRootUser ? 'dpkg' : 'sudo';
		const commandArgs = this.isRootUser ? args : ['dpkg', ...args];
		const maxRetries = 5;
		let lastError: string | undefined;

		for (let attempt = 0; attempt < maxRetries; attempt++) {
			if (attempt > 0) {
				const delay = Math.pow(2, attempt - 1) * 1000;
				this.log(`Retrying dpkg command (attempt ${attempt + 1}/${maxRetries}) after ${delay}ms`);
				await this.timeout(delay);
			}

			const result = this.run(command, ...commandArgs);
			if (result.error !== undefined) {
				lastError = `Failed to run command: ${result.error.message}`;
				break;
			}

			if (result.status === 0) {
				return;
			}

			lastError = `Command exited with code ${result.status}: ${result.stderr}`;
			const output = `${result.stdout}${result.stderr}`;
			if (!TestContext.dpkgLockError.test(output)) {
				break;
			}

			this.log(`dpkg lock is busy, waiting for the other package manager process to finish`);
		}

		this.error(lastError ?? `Command failed after ${maxRetries} attempts because the dpkg frontend lock remained busy`);
	}

	/**
	 * Kills a process and all its child processes.
	 * @param pid The process ID to kill.
	 */
	public killProcessTree(pid: number): void {
		this.log(`Killing process tree for PID: ${pid}`);
		if (os.platform() === 'win32') {
			spawnSync('taskkill', ['/T', '/F', '/PID', pid.toString()]);
		} else {
			process.kill(-pid, 'SIGKILL');
		}
		this.log(`Killed process tree for PID: ${pid}`);
	}

	/**
	 * Returns the Windows installation directory for VS Code based on the installation type and quality.
	 * @param type The type of installation ('user' or 'system').
	 * @returns The path to the VS Code installation directory.
	 */
	private getWindowsInstallDir(type: 'user' | 'system'): string {
		let parentDir: string;
		if (type === 'system') {
			parentDir = process.env.ProgramW6432 || process.env.PROGRAMFILES || '';
		} else {
			parentDir = path.join(process.env.LOCALAPPDATA || '', 'Programs');
		}

		switch (this.options.quality) {
			case 'stable':
				return path.join(parentDir, 'Microsoft VS Code');
			case 'insider':
				return path.join(parentDir, 'Microsoft VS Code Insiders');
			case 'exploration':
				return path.join(parentDir, 'Microsoft VS Code Exploration');
		}
	}

	/**
	 * Installs a Microsoft Installer package silently.
	 * @param installerPath The path to the installer executable.
	 * @returns The path to the installed VS Code executable.
	 */
	public installWindowsApp(type: 'user' | 'system', installerPath: string): string {
		this.log(`Installing ${installerPath} in silent mode`);
		this.runNoErrors(installerPath, '/silent', '/mergetasks=!runcode');
		this.log(`Installed ${installerPath} successfully`);

		const appDir = this.getWindowsInstallDir(type);
		let entryPoint: string;
		switch (this.options.quality) {
			case 'stable':
				entryPoint = path.join(appDir, 'Code.exe');
				break;
			case 'insider':
				entryPoint = path.join(appDir, 'Code - Insiders.exe');
				break;
			case 'exploration':
				entryPoint = path.join(appDir, 'Code - Exploration.exe');
				break;
		}

		if (!fs.existsSync(entryPoint)) {
			this.error(`Desktop entry point does not exist: ${entryPoint}`);
		}

		this.log(`Installed VS Code executable at: ${entryPoint}`);
		return entryPoint;
	}

	/**
	 * Uninstalls a Windows application silently.
	 * @param type The type of installation ('user' or 'system').
	 */
	public async uninstallWindowsApp(type: 'user' | 'system') {
		const appDir = this.getWindowsInstallDir(type);
		const uninstallerPath = path.join(appDir, 'unins000.exe');
		if (!fs.existsSync(uninstallerPath)) {
			this.error(`Uninstaller does not exist: ${uninstallerPath}`);
		}

		this.log(`Uninstalling VS Code from ${appDir} in silent mode`);
		this.runNoErrors(uninstallerPath, '/silent');
		this.log(`Uninstalled VS Code from ${appDir} successfully`);

		await this.timeout(2000);
		if (fs.existsSync(appDir)) {
			const remainingFiles: string[] = [];
			this.collectFiles(appDir, remainingFiles);
			const remainingFileList = remainingFiles.map(file => path.relative(appDir, file)).sort().join('\n') || '(no files)';
			this.error(`Installation directory still exists after uninstall: ${appDir}\nRemaining files:\n${remainingFileList}`);
		}
	}

	/**
	 * Installs VS Code Linux DEB package.
	 * @param packagePath The path to the DEB file.
	 * @returns The path to the installed VS Code executable.
	 */
	public async installDeb(packagePath: string): Promise<string> {
		const name = this.getLinuxBinaryName();
		const entryPoint = path.join('/usr/share', name, name);
		if (fs.existsSync(entryPoint)) {
			this.error(`Cannot install ${packagePath}: ${name} is already installed at ${entryPoint}. This usually means a previous test run was terminated before cleanup completed; investigate the prior failure rather than silencing this error.`);
		}

		this.log(`Installing ${packagePath} using DEB package manager`);
		await this.runDpkgNoErrors('-i', packagePath);
		this.log(`Installed ${packagePath} successfully`);

		this.log(`Installed VS Code executable at: ${entryPoint}`);
		return entryPoint;
	}

	/**
	 * Uninstalls VS Code Linux DEB package. Safe to call when the package is not
	 * installed (no-op) so that test cleanup in a `finally` block is always safe.
	 */
	public async uninstallDeb() {
		const name = this.getLinuxBinaryName();
		const packagePath = path.join('/usr/share', name, name);

		if (!fs.existsSync(packagePath)) {
			this.log(`DEB package ${name} not installed, skipping uninstall`);
			return;
		}

		this.log(`Uninstalling DEB package ${packagePath}`);
		await this.runDpkgNoErrors('-r', name);
		this.log(`Uninstalled DEB package ${packagePath} successfully`);

		await this.timeout(1000);
		if (fs.existsSync(packagePath)) {
			this.error(`Package still exists after uninstall: ${packagePath}`);
		}
	}

	/**
	 * Installs VS Code Linux RPM package.
	 * @param packagePath The path to the RPM file.
	 * @returns The path to the installed VS Code executable.
	 */
	public installRpm(packagePath: string): string {
		const name = this.getLinuxBinaryName();
		const installedBinary = path.join('/usr/bin', name);
		if (fs.existsSync(installedBinary)) {
			this.error(`Cannot install ${packagePath}: ${name} is already installed at ${installedBinary}. This usually means a previous test run was terminated before cleanup completed; investigate the prior failure rather than silencing this error.`);
		}

		this.log(`Installing ${packagePath} using RPM package manager`);
		this.runSudoNoErrors('rpm', '-i', packagePath);
		this.log(`Installed ${packagePath} successfully`);

		const entryPoint = path.join('/usr/share', name, name);
		this.log(`Installed VS Code executable at: ${entryPoint}`);
		return entryPoint;
	}

	/**
	 * Uninstalls VS Code Linux RPM package. Safe to call when the package is not
	 * installed (no-op) so that test cleanup in a `finally` block is always safe.
	 */
	public async uninstallRpm() {
		const name = this.getLinuxBinaryName();
		const packagePath = path.join('/usr/bin', name);

		if (!fs.existsSync(packagePath)) {
			this.log(`RPM package ${name} not installed, skipping uninstall`);
			return;
		}

		this.log(`Uninstalling RPM package ${packagePath}`);
		this.runSudoNoErrors('rpm', '-e', name);
		this.log(`Uninstalled RPM package ${packagePath} successfully`);

		await this.timeout(1000);
		if (fs.existsSync(packagePath)) {
			this.error(`Package still exists after uninstall: ${packagePath}`);
		}
	}

	/**
	 * Installs VS Code Linux Snap package.
	 * @param packagePath The path to the Snap file.
	 * @returns The path to the installed VS Code executable.
	 */
	public installSnap(packagePath: string): string {
		const name = this.getLinuxBinaryName();
		const snapWrapper = path.join('/snap/bin', name);
		if (fs.existsSync(snapWrapper)) {
			this.error(`Cannot install ${packagePath}: ${name} is already installed at ${snapWrapper}. This usually means a previous test run was terminated before cleanup completed; investigate the prior failure rather than silencing this error.`);
		}

		this.log(`Installing ${packagePath} using Snap package manager`);
		this.runSudoNoErrors('snap', 'install', packagePath, '--classic', '--dangerous');
		this.log(`Installed ${packagePath} successfully`);

		// Snap wrapper scripts are in /snap/bin, but actual Electron binary is in /snap/<package>/current/usr/share/
		const entryPoint = `/snap/${name}/current/usr/share/${name}/${name}`;
		this.log(`Installed VS Code executable at: ${entryPoint}`);
		return entryPoint;
	}

	/**
	 * Checks that the installed Snap command can start through its launcher.
	 */
	public verifySnapLauncher() {
		// The CLI requires an explicit user data directory when running as root.
		this.runNoErrors(path.join('/snap/bin', this.getLinuxBinaryName()), '--user-data-dir', this.createTempDir(), '--version');
	}

	/**
	 * Uninstalls VS Code Linux Snap package. Safe to call when the package is not
	 * installed (no-op) so that test cleanup in a `finally` block is always safe.
	 */
	public async uninstallSnap() {
		const name = this.getLinuxBinaryName();
		const packagePath = path.join('/snap/bin', name);

		if (!fs.existsSync(packagePath)) {
			this.log(`Snap package ${name} not installed, skipping uninstall`);
			return;
		}

		this.log(`Uninstalling Snap package ${packagePath}`);
		this.runSudoNoErrors('snap', 'remove', name);
		this.log(`Uninstalled Snap package ${packagePath} successfully`);

		await this.timeout(1000);
		if (fs.existsSync(packagePath)) {
			this.error(`Package still exists after uninstall: ${packagePath}`);
		}
	}

	/**
	 * Returns the Linux binary name based on quality.
	 */
	private getLinuxBinaryName(): string {
		switch (this.options.quality) {
			case 'stable':
				return 'code';
			case 'insider':
				return 'code-insiders';
			case 'exploration':
				return 'code-exploration';
		}
	}

	/**
	 * Returns the entry point executable for the VS Code Desktop installation in the specified directory.
	 * @param dir The directory of the VS Code installation.
	 * @returns The path to the entry point executable.
	 */
	public getDesktopEntryPoint(dir: string): string {
		let filePath: string = '';

		switch (os.platform()) {
			case 'darwin': {
				let appName: string;
				let binaryName: string;
				switch (this.options.quality) {
					case 'stable':
						appName = 'Visual Studio Code.app';
						binaryName = 'Code';
						break;
					case 'insider':
						appName = 'Visual Studio Code - Insiders.app';
						binaryName = 'Code - Insiders';
						break;
					case 'exploration':
						appName = 'Visual Studio Code - Exploration.app';
						binaryName = 'Code - Exploration';
						break;
				}
				filePath = path.join(dir, appName, 'Contents/MacOS', binaryName);
				break;
			}
			case 'linux': {
				let binaryName: string;
				switch (this.options.quality) {
					case 'stable':
						binaryName = `code`;
						break;
					case 'insider':
						binaryName = `code-insiders`;
						break;
					case 'exploration':
						binaryName = `code-exploration`;
						break;
				}
				filePath = path.join(dir, binaryName);
				break;
			}
			case 'win32': {
				let exeName: string;
				switch (this.options.quality) {
					case 'stable':
						exeName = 'Code.exe';
						break;
					case 'insider':
						exeName = 'Code - Insiders.exe';
						break;
					case 'exploration':
						exeName = 'Code - Exploration.exe';
						break;
				}
				filePath = path.join(dir, exeName);
				break;
			}
		}

		if (!filePath || !fs.existsSync(filePath)) {
			this.error(`Desktop entry point does not exist: ${filePath}`);
		}

		return filePath;
	}

	/**
	 * Returns the entry point executable for the VS Code CLI in the specified directory.
	 * @param dir The directory containing unpacked CLI files.
	 * @returns The path to the CLI entry point executable.
	 */
	public getCliEntryPoint(dir: string): string {
		let filename: string;
		switch (this.options.quality) {
			case 'stable':
				filename = 'code';
				break;
			case 'insider':
				filename = 'code-insiders';
				break;
			case 'exploration':
				filename = 'code-exploration';
				break;
		}

		if (os.platform() === 'win32') {
			filename += '.exe';
		}

		const entryPoint = path.join(dir, filename);
		if (!fs.existsSync(entryPoint)) {
			this.error(`CLI entry point does not exist: ${entryPoint}`);
		}

		return entryPoint;
	}

	/**
	 * Returns the entry point executable for the VS Code server in the specified directory.
	 * @param dir The directory containing unpacked server files.
	 * @param forWsl If true, returns the Linux entry point (for running in WSL on Windows).
	 * @returns The path to the server entry point executable.
	 */
	public getServerEntryPoint(dir: string, forWsl = false): string {
		let filename: string;
		switch (this.options.quality) {
			case 'stable':
				filename = 'code-server';
				break;
			case 'insider':
				filename = 'code-server-insiders';
				break;
			case 'exploration':
				filename = 'code-server-exploration';
				break;
		}

		if (os.platform() === 'win32' && !forWsl) {
			filename += '.cmd';
		}

		const entryPoint = path.join(this.getFirstSubdirectory(dir), 'bin', filename);
		if (!fs.existsSync(entryPoint)) {
			this.error(`Server entry point does not exist: ${entryPoint}`);
		}

		return entryPoint;
	}

	/**
	 * Returns the first subdirectory within the specified directory.
	 */
	public getFirstSubdirectory(dir: string): string {
		const subDir = fs.readdirSync(dir, { withFileTypes: true }).filter(o => o.isDirectory()).at(0)?.name;
		if (!subDir) {
			this.error(`No subdirectories found in directory: ${dir}`);
		}
		return path.join(dir, subDir);
	}

	/**
	 * Creates a portable data directory in the specified unpacked VS Code directory.
	 * @param dir The directory where VS Code was unpacked.
	 * @returns The path to the created portable data directory.
	 */
	public createPortableDataDir(dir: string): string {
		const dataDir = path.join(dir, os.platform() === 'darwin' ? 'code-portable-data' : 'data');

		this.log(`Creating portable data directory: ${dataDir}`);
		fs.mkdirSync(dataDir, { recursive: true });
		this.log(`Created portable data directory: ${dataDir}`);

		return dataDir;
	}

	/**
	 * Launches a web browser for UI testing.
	 * @returns The launched Browser instance.
	 */
	public async launchBrowser(): Promise<Browser> {
		this.log(`Launching web browser`);
		const headless = this.options.headlessBrowser;
		switch (os.platform()) {
			case 'darwin': {
				return await webkit.launch({ headless });
			}
			case 'win32': {
				const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
				this.log(`Using Chromium executable at: ${executablePath}`);
				return await chromium.launch({ headless, executablePath });
			}
			case 'linux':
			default: {
				const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? '/usr/bin/chromium-browser';
				this.log(`Using Chromium executable at: ${executablePath}`);
				return await chromium.launch({
					headless,
					executablePath,
					args: [
						'--disable-gpu',
						'--disable-gpu-compositing',
						'--disable-software-rasterizer',
						'--no-zygote',
					]
				});
			}
		}
	}

	/**
	 * Awaits a page promise, sets the default timeout and blocks experiment assignments.
	 * Sanity tests check the build itself, so they run without the experiment treatments (ExP)
	 * that are live for users at the time, which change without a build. Desktop apps also get
	 * `--disable-experiments`, which a browser workbench has no equivalent for.
	 * @param pagePromise The promise that resolves to a Page.
	 * @returns The page with the timeout configured.
	 */
	public async getPage(pagePromise: Promise<Page>): Promise<Page> {
		const page = await pagePromise;
		page.setDefaultTimeout(3 * 60 * 1000);
		await page.route(experimentsUrlPattern, route => route.abort('blockedbyclient'));
		return page;
	}

	/**
	 * Closes a Playwright Electron application gracefully, falling back to a forced
	 * kill of the process tree if the close hangs (for example after a renderer crash).
	 */
	public async closeElectronApp(app: ElectronApplication, timeoutMs = 60_000): Promise<void> {
		this.log('Closing the application');
		const pid = app.process().pid;
		let timeoutHandle: NodeJS.Timeout | undefined;
		try {
			await Promise.race([
				app.close(),
				new Promise<never>((_, reject) => {
					timeoutHandle = setTimeout(
						() => reject(new Error(`app.close() did not complete within ${timeoutMs}ms`)),
						timeoutMs,
					);
				}),
			]);
		} catch (error) {
			this.warn(`Failed to close application gracefully: ${error instanceof Error ? error.message : String(error)}`);
			if (pid) {
				try {
					this.killProcessTree(pid);
				} catch (killError) {
					this.warn(`Failed to force-kill application process tree: ${killError instanceof Error ? killError.message : String(killError)}`);
				}
			}
		} finally {
			if (timeoutHandle) {
				clearTimeout(timeoutHandle);
			}
		}
	}

	/**
	 * Returns a per-test crash dump directory for the desktop app to use with
	 * `--crash-reporter-directory`. Returns undefined if `--crash-dumps-dir` was
	 * not provided.
	 */
	public getCrashDumpsDir(): string | undefined {
		if (!this.options.crashDumpsDir || !this.currentTestName) {
			return undefined;
		}
		const sanitizedName = this.currentTestName.replace(/[^a-zA-Z0-9_-]/g, '_');
		return path.join(this.options.crashDumpsDir, sanitizedName);
	}

	/**
	 * Captures a screenshot of the current page if one is active.
	 */
	public async captureScreenshot(page: Page) {
		if (!this.currentTestName) {
			return;
		}

		try {
			const screenshotDir = this.options.screenshotsDir ?? path.join(this.osTempDir, 'vscode-sanity-screenshots');
			fs.mkdirSync(screenshotDir, { recursive: true });
			const sanitizedName = this.currentTestName.replace(/[^a-zA-Z0-9_-]/g, '_');
			const screenshotPath = path.join(screenshotDir, `${sanitizedName}-${++this.screenshotCounter}.png`);
			await page.screenshot({ path: screenshotPath, fullPage: true });
			this.log(`Screenshot saved to: ${screenshotPath}`);
		} catch (e) {
			this.warn(`Failed to capture screenshot: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	/**
	 * Copies VS Code's own process logs ({@link capturedLogNames}) from `logsDir` into the screenshots
	 * directory, so they are uploaded with the screenshots. Extension output logs are not copied. Overwrites an
	 * earlier copy for the same test. Each file keeps at most its last `maxFileBytes` bytes, and
	 * copying stops once `maxTotalBytes` are copied.
	 */
	public captureLogs(logsDir: string, maxFileBytes = maxCapturedLogFileBytes, maxTotalBytes = maxCapturedLogBytes) {
		if (!this.currentTestName) {
			return;
		}

		try {
			if (!fs.existsSync(logsDir)) {
				this.warn(`No logs to capture in ${logsDir}`);
				return;
			}
			const screenshotDir = this.options.screenshotsDir ?? path.join(this.osTempDir, 'vscode-sanity-screenshots');
			const sanitizedName = this.currentTestName.replace(/[^a-zA-Z0-9_-]/g, '_');
			const targetDir = path.join(screenshotDir, `${sanitizedName}-logs`);
			fs.rmSync(targetDir, { recursive: true, force: true });

			// Collect first, then copy in allowlist order (most useful logs first), so the size cap is deterministic.
			const sources: string[] = [];
			const pending = [logsDir];
			for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
				for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
					// Dirent types do not follow symlinks, so a symlink is neither a directory nor a file here and is skipped.
					const source = path.join(dir, entry.name);
					if (entry.isDirectory()) {
						pending.push(source);
					} else if (entry.isFile() && capturedLogRanks.has(entry.name)) {
						sources.push(source);
					}
				}
			}
			sources.sort((a, b) => capturedLogRanks.get(path.basename(a))! - capturedLogRanks.get(path.basename(b))! || a.localeCompare(b));

			let totalBytes = 0;
			let fileCount = 0;
			for (const source of sources) {
				const size = fs.statSync(source).size;
				if (size === 0) {
					continue;
				}
				if (totalBytes >= maxTotalBytes) {
					this.warn(`Stopped capturing logs after ${totalBytes} bytes`);
					break;
				}
				const bytes = Math.min(size, maxFileBytes, maxTotalBytes - totalBytes);
				const buffer = Buffer.alloc(bytes);
				let bytesRead = 0;
				const fd = fs.openSync(source, 'r');
				try {
					while (bytesRead < bytes) {
						const read = fs.readSync(fd, buffer, bytesRead, bytes - bytesRead, size - bytes + bytesRead);
						if (read === 0) {
							break;
						}
						bytesRead += read;
					}
				} finally {
					fs.closeSync(fd);
				}
				if (bytesRead === 0) {
					continue;
				}
				const target = path.join(targetDir, path.relative(logsDir, source));
				fs.mkdirSync(path.dirname(target), { recursive: true });
				fs.writeFileSync(target, buffer.subarray(0, bytesRead));
				totalBytes += bytesRead;
				fileCount++;
			}
			if (fileCount === 0) {
				this.log(`No non-empty log files to capture in ${logsDir}`);
			} else {
				this.log(`Captured ${fileCount} log files (${totalBytes} bytes) to: ${targetDir}`);
			}
		} catch (e) {
			this.warn(`Failed to capture logs: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	/**
	 * Writes a diagnostics file for the current test into the screenshots directory, as
	 * `<test>-<fileName>`, so it is uploaded with the screenshots.
	 */
	public writeDiagnostics(fileName: string, content: string | Buffer) {
		if (!this.currentTestName) {
			return;
		}

		try {
			const screenshotDir = this.options.screenshotsDir ?? path.join(this.osTempDir, 'vscode-sanity-screenshots');
			fs.mkdirSync(screenshotDir, { recursive: true });
			const sanitizedName = this.currentTestName.replace(/[^a-zA-Z0-9_-]/g, '_');
			const target = path.join(screenshotDir, `${sanitizedName}-${fileName}`);
			fs.writeFileSync(target, content);
			this.log(`Diagnostics saved to: ${target}`);
		} catch (e) {
			this.warn(`Failed to write diagnostics ${fileName}: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	/**
	 * Constructs a web server URL with optional token and folder parameters.
	 * @param port The port number of the web server.
	 * @param token The optional authentication token.
	 * @param folder The optional workspace folder path to open.
	 * @returns The constructed web server URL.
	 */
	public getWebServerUrl(port: string, token?: string, folder?: string): URL {
		const url = new URL(`http://localhost:${port}`);
		if (token) {
			url.searchParams.set('tkn', token);
		}
		if (folder) {
			folder = folder.replaceAll('\\', '/');
			if (!folder.startsWith('/')) {
				folder = `/${folder}`;
			}
			url.searchParams.set('folder', folder);
		}
		return url;
	}

	/**
	 * Returns the tunnel URL for the VS Code server.
	 * @param baseUrl The base URL for *vscode.dev/tunnel connection.
	 * @param workspaceDir Optional folder path to open
	 * @returns The tunnel URL with folder in pathname.
	 */
	public getTunnelUrl(baseUrl: string, workspaceDir?: string): string {
		const url = new URL(baseUrl);
		url.searchParams.set('vscode-version', this.options.commit);
		if (workspaceDir) {
			let folder = workspaceDir.replaceAll('\\', '/');
			if (!folder.startsWith('/')) {
				folder = `/${folder}`;
			}
			url.pathname = url.pathname.replace(/\/+$/, '') + folder;
		}
		return url.toString();
	}

	/**
	 * Returns a random alphanumeric token of length 10.
	 */
	public getRandomToken(): string {
		return Array.from({ length: 10 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
	}

	/**
	 * Returns a unique port number, starting from 3010 and incrementing.
	 */
	public getUniquePort(): string {
		return String(this.nextPort++);
	}

	/**
	 * Returns the default WSL server extensions directory path.
	 * @returns The path to the extensions directory (e.g., '~/.vscode-server-insiders/extensions').
	 */
	public getWslServerExtensionsDir(): string {
		let serverDir: string;
		switch (this.options.quality) {
			case 'stable':
				serverDir = '.vscode-server';
				break;
			case 'insider':
				serverDir = '.vscode-server-insiders';
				break;
			case 'exploration':
				serverDir = '.vscode-server-exploration';
				break;
		}
		return `~/${serverDir}/extensions`;
	}

	/**
	 * Runs a VS Code command-line application (such as server or CLI).
	 * @param name The name of the app as it will appear in logs.
	 * @param command Command to run.
	 * @param args Arguments for the command.
	 * @param onLine Callback to handle output lines.
	 */
	public async runCliApp(name: string, command: string, args: string[], onLine: (text: string) => Promise<boolean | void | undefined>) {
		this.log(`Starting ${name} with command line: ${command} ${args.join(' ')}`);

		const app = spawn(command, args, {
			shell: /\.(sh|cmd)$/.test(command),
			detached: !this.capabilities.has('windows'),
			stdio: ['ignore', 'pipe', 'pipe'],
		});

		try {
			await new Promise<void>((resolve, reject) => {
				app.stderr.on('data', (data) => {
					const text = `[${name}] ${data.toString().trim()}`;
					if (this.isNonFatalCliStderr(text)) {
						this.log(text);
					} else {
						reject(new Error(text));
					}
				});

				let terminated = false;
				app.stdout.on('data', (data) => {
					const text = data.toString().trim();
					if (/\berror\b/.test(text)) {
						reject(new Error(`[${name}] ${text}`));
					}

					for (const line of text.split('\n')) {
						this.log(`[${name}] ${line}`);
						onLine(line).then((result) => {
							if (terminated = !!result) {
								this.log(`Terminating ${name} process`);
								resolve();
							}
						}).catch(reject);
					}
				});

				app.on('error', reject);
				app.on('exit', (code) => {
					if (code === 0) {
						resolve();
					} else if (!terminated) {
						reject(new Error(`[${name}] Exited with code ${code}`));
					}
				});
			});
		} finally {
			this.killProcessTree(app.pid!);
		}
	}

	private isNonFatalCliStderr(text: string): boolean {
		// Extension download retry warnings are expected; if all retries fail, the UI test still fails.
		text = text.replace(/^.*Failed downloading (?:vsix|sigzip)\. .*Retry again\.\.\..*$/gm, '').trim();
		return !text
			|| /ECONNRESET|ECONNABORTED|ECANCELED|EPIPE|SIGPIPE/.test(text)
			|| /(^|\n)(?:\[[^\]]+\]\s*)?(?:\(node:\d+\)\s*)?(?:\[[A-Z0-9]+\]\s*)?(?:[A-Za-z]+Warning|Warning):/.test(text);
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { getErrorMessage, isCancellationError } from '../../../../base/common/errors.js';
import { basename } from '../../../../base/common/path.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { NullLogService } from '../../../log/common/log.js';
import { IRequestService } from '../../../request/common/request.js';
import { compareAppleContainerVersions } from '../../common/appleContainerInstaller.js';
import { AppleContainerInstallerService, getAppleContainerInstallerPackage, IAppleContainerInstallerPackage, ICommandResult, isAppleContainerPackageAssessment, isAppleContainerPackageSignature, parseAppleContainerVersion } from '../../node/appleContainerInstaller.js';

/** A release as GitHub's releases API returns it, with only the properties the installer reads. */
function release(tag: string, assets: readonly { readonly name: string; readonly url?: string; readonly digest?: string | null }[]) {
	return {
		tag_name: tag,
		assets: assets.map(asset => ({
			name: asset.name,
			browser_download_url: asset.url ?? `https://github.com/apple/container/releases/download/${tag}/${asset.name}`,
			size: 169630704,
			digest: asset.digest ?? null,
		})),
	};
}

/** `pkgutil --check-signature` of Apple's container 1.7.1 installer package. */
const signedPackage = [
	'Package "container-1.7.1-installer-signed.pkg":',
	'   Status: signed by a developer certificate issued by Apple for distribution',
	'   Notarization: trusted by the Apple notary service',
	'   Signed with a trusted timestamp on: 2026-11-07 00:10:04 +0000',
	'   Certificate Chain:',
	'    1. Developer ID Installer: Apple Inc. - Containerization (UPBK2H6LZM)',
	'       Expires: 2030-06-04 16:44:29 +0000',
	'       SHA256 Fingerprint:',
	'           45 19 B4 3D 00 F5 5E C6 31 38 D4 03 DE 1F 3C 54 23 90 EA E3 D8 2E ',
	'           59 C1 84 38 46 FB DF E1 4F 5B',
	'       ------------------------------------------------------------------------',
	'    2. Developer ID Certification Authority',
	'       Expires: 2031-09-17 00:00:00 +0000',
	'       ------------------------------------------------------------------------',
	'    3. Apple Root CA',
	'       Expires: 2035-02-09 21:40:36 +0000',
	'',
].join('\n');

/** `spctl --assess --type install -vv` of Apple's container 1.7.1 installer package. */
const acceptedPackage = [
	'container-1.7.1-installer-signed.pkg: accepted',
	'source=Notarized Developer ID',
	'origin=Developer ID Installer: Apple Inc. - Containerization (UPBK2H6LZM)',
	'',
].join('\n');

/** Installs from fake releases with fake commands, on a supported Mac. */
class TestAppleContainerInstallerService extends AppleContainerInstallerService {
	readonly commands: string[] = [];
	/** The `container` CLI that Dev Containers use, when installed. */
	executable: string | undefined;
	installedVersion: string | undefined;
	/** What `container --version` prints, when not the output of {@link installedVersion}. */
	versionOutput: ICommandResult | undefined;
	/** macOS Installer of the next installations; later ones quit right away. */
	readonly installers: Promise<ICommandResult>[] = [];
	readonly installerOpened = new DeferredPromise<void>();

	constructor() {
		super(new NullLogService(), new class extends mock<IRequestService>() { }, new TestConfigurationService(), new class extends mock<INativeEnvironmentService>() { });
	}

	protected override _getDarwinVersion(): number {
		return 25;
	}

	protected override async _findContainerExecutable(): Promise<string | undefined> {
		return this.executable;
	}

	protected override async _fetchRelease(): Promise<IAppleContainerInstallerPackage> {
		return { version: '1.7.1', name: 'container-1.7.1-installer-signed.pkg', url: 'https://github.com/apple/container/releases/download/1.7.1/container-1.7.1-installer-signed.pkg', size: 1 };
	}

	protected override async _download(): Promise<void> { }

	protected override async _runCommand(command: string, args: readonly string[], _token: CancellationToken): Promise<ICommandResult> {
		this.commands.push(`${basename(command)} ${args.join(' ')}`);
		switch (command) {
			case '/usr/bin/sw_vers': return { code: 0, stdout: '26.1\n', stderr: '' };
			case '/usr/sbin/sysctl': return { code: 0, stdout: '1\n', stderr: '' };
			case '/usr/sbin/pkgutil': return { code: 0, stdout: signedPackage, stderr: '' };
			case '/usr/sbin/spctl': return { code: 0, stdout: '', stderr: acceptedPackage };
			case '/usr/bin/open':
				this.installerOpened.complete();
				return this.installers.shift() ?? { code: 0, stdout: '', stderr: '' };
		}
		if (args[0] === '--version' && this.versionOutput) {
			return this.versionOutput;
		}
		if (args[0] === '--version' && this.installedVersion) {
			return { code: 0, stdout: `container CLI version ${this.installedVersion} (build: release, commit: a15b460)\n`, stderr: '' };
		}
		// The services don't run.
		return { code: 1, stdout: '', stderr: '' };
	}
}

function getOutcome(promise: Promise<unknown>): Promise<string> {
	return promise.then(() => 'resolved', error => isCancellationError(error) ? 'cancelled' : getErrorMessage(error));
}

suite('Apple container installer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('rejects other installations until macOS Installer quits, also when the installation that opened it was cancelled', async () => {
		const service = store.add(new TestAppleContainerInstallerService());
		const installer = new DeferredPromise<ICommandResult>();
		service.installers.push(installer.p);
		const cancelled = getOutcome(service.install('cancelled', '1.7.1'));
		await service.installerOpened.p;
		await service.cancelInstall('cancelled');
		const outcomes = [await cancelled, await getOutcome(service.install('whileOpen', '1.7.1'))];
		installer.complete({ code: 0, stdout: '', stderr: '' });
		await timeout(0);
		outcomes.push(await getOutcome(service.install('afterQuit', '1.7.1')));
		assert.deepStrictEqual({ outcomes, installersOpened: service.commands.filter(command => command.startsWith('open ')).length }, {
			outcomes: ['cancelled', 'Apple container is already being installed.', 'resolved'],
			installersOpened: 2,
		});
	});

	test('installs only a newer version of the CLI that Dev Containers use, and only the CLI of Apple\'s installer package', async () => {
		const versionUnknownError = 'Could not read the version of Apple container at /usr/local/bin/container. Check that `/usr/local/bin/container --version` works, or uninstall it with uninstall-container.sh, then try again.';
		const run = async (executable: string | undefined, installedVersion?: string, versionOutput?: ICommandResult) => {
			const service = store.add(new TestAppleContainerInstallerService());
			service.executable = executable;
			service.installedVersion = installedVersion;
			service.versionOutput = versionOutput;
			const installation = await service.getInstallation();
			const outcome = await getOutcome(service.install('install', '1.7.1'));
			return { installation, outcome, installerOpened: service.installerOpened.isSettled };
		};
		assert.deepStrictEqual({
			notInstalled: await run(undefined),
			older: await run('/usr/local/bin/container', '1.6.0'),
			// Another window may have installed it since the user confirmed.
			same: await run('/usr/local/bin/container', '1.7.1'),
			newer: await run('/usr/local/bin/container', '1.8.0'),
			homebrew: await run('/opt/homebrew/bin/container', '1.6.0'),
			// Could be a downgrade, and its services would not be stopped.
			failedVersion: await run('/usr/local/bin/container', undefined, { code: 1, stdout: '', stderr: 'dyld: Library not loaded\n' }),
			unrecognizedVersion: await run('/usr/local/bin/container', undefined, { code: 0, stdout: 'container CLI\n', stderr: '' }),
		}, {
			notInstalled: { installation: { macOSVersion: '26.1' }, outcome: 'resolved', installerOpened: true },
			older: { installation: { macOSVersion: '26.1', installedVersion: '1.6.0' }, outcome: 'resolved', installerOpened: true },
			same: { installation: { macOSVersion: '26.1', installedVersion: '1.7.1' }, outcome: 'resolved', installerOpened: false },
			newer: { installation: { macOSVersion: '26.1', installedVersion: '1.8.0' }, outcome: 'resolved', installerOpened: false },
			homebrew: {
				installation: { macOSVersion: '26.1', installedVersion: '1.6.0', otherExecutable: '/opt/homebrew/bin/container' },
				outcome: 'Dev Containers use Apple container at /opt/homebrew/bin/container, which its installer package doesn\'t update.',
				installerOpened: false,
			},
			failedVersion: { installation: { macOSVersion: '26.1', versionUnknown: true }, outcome: versionUnknownError, installerOpened: false },
			unrecognizedVersion: { installation: { macOSVersion: '26.1', versionUnknown: true }, outcome: versionUnknownError, installerOpened: false },
		});
	});

	test('selects the signed installer package of a release', () => {
		const signed = 'container-1.7.1-installer-signed.pkg';
		const digest = 'sha256:B6739CAF3D47CA53A78F1A7EDF32521420A75C7941838C3CEFA75F30B80F5A97';
		assert.deepStrictEqual({
			versionedName: getAppleContainerInstallerPackage(release('1.7.1', [{ name: 'container-dSYM.zip' }, { name: 'container-installer-unsigned.pkg' }, { name: signed, digest }])),
			// Apple's update script prefers this name, which older releases used.
			unversionedName: getAppleContainerInstallerPackage(release('0.5.0', [{ name: 'container-0.5.0-installer-signed.pkg' }, { name: 'container-installer-signed.pkg' }])),
			unsignedOnly: getAppleContainerInstallerPackage(release('1.7.1', [{ name: 'container-installer-unsigned.pkg' }, { name: 'container-1.7.1-installer-unsigned.pkg' }])),
			otherHost: getAppleContainerInstallerPackage(release('1.7.1', [{ name: signed, url: `https://example.com/apple/container/releases/download/1.7.1/${signed}` }])),
			otherRelease: getAppleContainerInstallerPackage(release('1.7.1', [{ name: signed, url: `https://github.com/apple/container/releases/download/1.6.0/${signed}` }])),
			invalidVersion: getAppleContainerInstallerPackage(release('../1.7.1', [{ name: 'container-installer-signed.pkg' }])),
			malformed: getAppleContainerInstallerPackage({ tag_name: '1.7.1' }),
		}, {
			versionedName: {
				version: '1.7.1',
				name: signed,
				url: `https://github.com/apple/container/releases/download/1.7.1/${signed}`,
				size: 169630704,
				sha256: 'b6739caf3d47ca53a78f1a7edf32521420a75c7941838c3cefa75f30b80f5a97',
			},
			unversionedName: {
				version: '0.5.0',
				name: 'container-installer-signed.pkg',
				url: 'https://github.com/apple/container/releases/download/0.5.0/container-installer-signed.pkg',
				size: 169630704,
			},
			unsignedOnly: undefined,
			otherHost: undefined,
			otherRelease: undefined,
			invalidVersion: undefined,
			malformed: undefined,
		});
	});

	test('accepts only packages that Apple container\'s team signed and Apple notarized', () => {
		assert.deepStrictEqual({
			signature: {
				signed: isAppleContainerPackageSignature(signedPackage),
				unsigned: isAppleContainerPackageSignature('Package "unsigned.pkg":\n   Status: no signature\n'),
				otherTeam: isAppleContainerPackageSignature(signedPackage.replace('(UPBK2H6LZM)', '(ABCDE12345)')),
				applicationCertificate: isAppleContainerPackageSignature(signedPackage.replace('Developer ID Installer:', 'Developer ID Application:')),
				notNotarized: isAppleContainerPackageSignature(signedPackage.replace('   Notarization: trusted by the Apple notary service\n', '')),
				teamOnlyInChain: isAppleContainerPackageSignature(signedPackage.replace('Apple Inc. - Containerization (UPBK2H6LZM)', 'Someone Else (ABCDE12345)').replace('3. Apple Root CA', '3. Apple Root CA (UPBK2H6LZM)')),
			},
			assessment: {
				accepted: isAppleContainerPackageAssessment(acceptedPackage),
				rejected: isAppleContainerPackageAssessment('unsigned.pkg: rejected\nsource=no usable signature\n'),
				otherTeam: isAppleContainerPackageAssessment(acceptedPackage.replace('(UPBK2H6LZM)', '(ABCDE12345)')),
				notNotarized: isAppleContainerPackageAssessment(acceptedPackage.replace('source=Notarized Developer ID', 'source=Developer ID')),
				gatekeeperDisabled: isAppleContainerPackageAssessment('container-1.7.1-installer-signed.pkg: accepted\noverride=security disabled\n'),
			},
		}, {
			signature: { signed: true, unsigned: false, otherTeam: false, applicationCertificate: false, notNotarized: false, teamOnlyInChain: false },
			assessment: { accepted: true, rejected: false, otherTeam: false, notNotarized: false, gatekeeperDisabled: false },
		});
	});

	test('reads and compares versions', () => {
		assert.deepStrictEqual({
			installed: parseAppleContainerVersion('container CLI version 1.7.1 (build: release, commit: a15b460)\n'),
			unknown: parseAppleContainerVersion('container: command not found'),
			comparisons: [['1.7.1', '1.7.1'], ['1.6.0', '1.7.1'], ['1.10.0', '1.9.9'], ['1.7', '1.7.0']].map(([a, b]) => Math.sign(compareAppleContainerVersions(a, b))),
		}, {
			installed: '1.7.1',
			unknown: undefined,
			comparisons: [0, -1, 1, 0],
		});
	});
});

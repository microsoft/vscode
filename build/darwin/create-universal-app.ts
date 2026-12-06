/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import fs from 'fs';
import minimatch from 'minimatch';
import { makeUniversalApp } from 'vscode-universal-bundler';
import type { IAgentSdkResults } from '../agent-sdk/common.ts';

const root = path.dirname(path.dirname(import.meta.dirname));

const nodeModulesBases = [
	path.join('Contents', 'Resources', 'app', 'node_modules'),
	path.join('Contents', 'Resources', 'app', 'node_modules.asar.unpacked')
];

/**
 * ASAR-internal paths allowed to exist in only one architecture's archive.
 * The merger's globs do not match dotfiles implicitly, so SDK plugin metadata
 * and their hidden directory need explicit patterns.
 */
export const singleArchFiles = `{${[
	'**/@github/copilot-darwin-*',
	'**/@github/copilot-darwin-*/**',
	'**/@microsoft/copilot-sdk-darwin-*',
	'**/@microsoft/copilot-sdk-darwin-*/**',
	'**/@microsoft/copilot-sdk-darwin-*/plugins/*/.*',
	'**/@microsoft/copilot-sdk-darwin-*/plugins/*/.plugin/**',
	'**/@github/copilot/prebuilds/darwin-*',
	'**/@github/copilot/prebuilds/darwin-*/**',
	'**/@github/copilot/tgrep/bin/darwin-*',
	'**/@github/copilot/tgrep/bin/darwin-*/**',
	'**/@github/copilot/sdk/tgrep/bin/darwin-*',
	'**/@github/copilot/sdk/tgrep/bin/darwin-*/**',
	'**/@github/copilot/sdk/prebuilds/darwin-*',
	'**/@github/copilot/sdk/prebuilds/darwin-*/**',
	'**/@github/copilot/sdk/ripgrep/bin/darwin-*',
	'**/@github/copilot/sdk/ripgrep/bin/darwin-*/**',
	'**/@vscode/ripgrep-universal/bin/darwin-*',
	'**/@vscode/ripgrep-universal/bin/darwin-*/**',
	'**/@vscode/os-proxy-resolver-darwin-*',
	'**/@vscode/os-proxy-resolver-darwin-*/**',
	'**/foundry-local-sdk/prebuilds',
	'**/foundry-local-sdk/prebuilds/darwin-arm64',
	'**/foundry-local-sdk/prebuilds/darwin-arm64/**',
].join(',')}}`;

const x64ArchFiles = `{${[
	'*/kerberos.node',
	'**/extensions/microsoft-authentication/dist/libmsalruntime.dylib',
	'**/extensions/microsoft-authentication/dist/msal-node-runtime.node',
	'**/node_modules/@github/copilot-darwin-*/**',
	'**/node_modules/@microsoft/copilot-sdk-darwin-*/**',
	'**/node_modules/@github/copilot/prebuilds/darwin-*/*',
	'**/node_modules/@github/copilot/tgrep/bin/darwin-*/*',
	'**/node_modules/@github/copilot/sdk/tgrep/bin/darwin-*/*',
	'**/node_modules.asar.unpacked/@github/copilot-darwin-*/**',
	'**/node_modules.asar.unpacked/@microsoft/copilot-sdk-darwin-*/**',
	'**/node_modules.asar.unpacked/@github/copilot/prebuilds/darwin-*/*',
	'**/node_modules.asar.unpacked/@github/copilot/tgrep/bin/darwin-*/*',
	'**/node_modules.asar.unpacked/@github/copilot/sdk/tgrep/bin/darwin-*/*',
	'**/node_modules/@vscode/ripgrep-universal/bin/darwin-*/*',
	'**/node_modules.asar.unpacked/@vscode/ripgrep-universal/bin/darwin-*/*',
	'**/node_modules/@vscode/os-proxy-resolver-darwin-*/**',
	'**/node_modules.asar.unpacked/@vscode/os-proxy-resolver-darwin-*/**',
].join(',')}}`;

/**
 * Ensures a directory exists in both the x64 and arm64 app bundles by copying
 * it from whichever build has it to the one that does not. This is needed for
 * platform-specific native module directories that npm only installs for the
 * host architecture.
 */
function crossCopyPlatformDir(x64AppPath: string, arm64AppPath: string, relativePath: string): void {
	const inX64 = path.join(x64AppPath, relativePath);
	const inArm64 = path.join(arm64AppPath, relativePath);

	if (fs.existsSync(inX64) && !fs.existsSync(inArm64)) {
		fs.mkdirSync(inArm64, { recursive: true });
		fs.cpSync(inX64, inArm64, { recursive: true });
	} else if (fs.existsSync(inArm64) && !fs.existsSync(inX64)) {
		fs.mkdirSync(inX64, { recursive: true });
		fs.cpSync(inArm64, inX64, { recursive: true });
	}
}

export function reconcileAgentSdkIntegrity(x64ProductPath: string, arm64ProductPath: string): void {
	type Product = { agentSdks?: IAgentSdkResults };
	const x64Product = JSON.parse(fs.readFileSync(x64ProductPath, 'utf8')) as Product;
	const arm64Product = JSON.parse(fs.readFileSync(arm64ProductPath, 'utf8')) as Product;
	const x64Sdks = x64Product.agentSdks;
	const arm64Sdks = arm64Product.agentSdks;
	if (!x64Sdks && !arm64Sdks) {
		return;
	}
	if (!x64Sdks || !arm64Sdks || Object.keys(x64Sdks).sort().join(',') !== Object.keys(arm64Sdks).sort().join(',')) {
		throw new Error('The macOS builds have different agent SDK configurations.');
	}
	for (const [sdk, x64] of Object.entries(x64Sdks)) {
		const arm64 = arm64Sdks[sdk];
		const x64Integrity = x64.integrityByTarget?.['darwin-x64'];
		const arm64Integrity = arm64.integrityByTarget?.['darwin-arm64'];
		if (x64.version !== arm64.version || x64.urlTemplate !== arm64.urlTemplate
			|| !x64Integrity || !arm64Integrity
			|| ![x64Integrity.archiveSha256, x64Integrity.treeSha256, arm64Integrity.archiveSha256, arm64Integrity.treeSha256]
				.every(hash => /^[a-f0-9]{64}$/.test(hash))) {
			throw new Error(`The macOS builds have incompatible integrity data for the ${sdk} SDK.`);
		}
		const merged: IAgentSdkResults[string] = {
			version: x64.version,
			urlTemplate: x64.urlTemplate,
			integrityByTarget: { 'darwin-x64': x64Integrity, 'darwin-arm64': arm64Integrity },
		};
		x64Sdks[sdk] = merged;
		arm64Sdks[sdk] = merged;
	}
	fs.writeFileSync(x64ProductPath, JSON.stringify(x64Product, null, '\t'));
	fs.writeFileSync(arm64ProductPath, JSON.stringify(arm64Product, null, '\t'));
}

async function main(buildDir?: string) {
	const arch = process.env['VSCODE_ARCH'];

	if (!buildDir) {
		throw new Error('Build dir not provided');
	}

	const product = JSON.parse(fs.readFileSync(path.join(root, 'product.json'), 'utf8'));
	const appName = product.nameLong + '.app';
	const x64AppPath = path.join(buildDir, 'VSCode-darwin-x64', appName);
	const arm64AppPath = path.join(buildDir, 'VSCode-darwin-arm64', appName);
	const asarRelativePath = path.join('Contents', 'Resources', 'app', 'node_modules.asar');
	const outAppPath = path.join(buildDir, `VSCode-darwin-${arch}`, appName);
	const productJsonPath = path.resolve(outAppPath, 'Contents', 'Resources', 'app', 'product.json');
	reconcileAgentSdkIntegrity(
		path.join(x64AppPath, 'Contents', 'Resources', 'app', 'product.json'),
		path.join(arm64AppPath, 'Contents', 'Resources', 'app', 'product.json'),
	);
	crossCopyPlatformDir(x64AppPath, arm64AppPath, path.join('Contents', 'Resources', 'app', 'node-compile-cache'));

	// Copilot SDK ships platform-specific native binaries that npm only installs
	// for the host architecture. The universal app merger requires both builds to
	// have identical file trees, so we cross-copy each missing directory from the
	// other build. The binaries are then excluded from comparison (filesToSkip)
	// and the x64 binary is tagged as arch-specific (x64ArchFiles) so the merger
	// keeps both.
	for (const plat of ['darwin-x64', 'darwin-arm64']) {
		for (const base of nodeModulesBases) {
			// @github/copilot-{platform} packages (e.g. copilot-darwin-x64)
			crossCopyPlatformDir(x64AppPath, arm64AppPath, path.join(base, '@github', `copilot-${plat}`));
			// @microsoft/copilot-sdk-{platform} packages
			crossCopyPlatformDir(x64AppPath, arm64AppPath, path.join(base, '@microsoft', `copilot-sdk-${plat}`));
			// @vscode/os-proxy-resolver-{platform} packages
			crossCopyPlatformDir(x64AppPath, arm64AppPath, path.join(base, '@vscode', `os-proxy-resolver-${plat}`));
			// @github/copilot/prebuilds/{platform} (pty.node, spawn-helper)
			crossCopyPlatformDir(x64AppPath, arm64AppPath, path.join(base, '@github', 'copilot', 'prebuilds', plat));
			// @github/copilot/tgrep/bin/{platform} (tgrep binary)
			crossCopyPlatformDir(x64AppPath, arm64AppPath, path.join(base, '@github', 'copilot', 'tgrep', 'bin', plat));
			// @github/copilot/sdk/tgrep/bin/{platform} (tgrep binary)
			crossCopyPlatformDir(x64AppPath, arm64AppPath, path.join(base, '@github', 'copilot', 'sdk', 'tgrep', 'bin', plat));
			// @vscode/ripgrep-universal/bin/{platform} (rg binary)
			crossCopyPlatformDir(x64AppPath, arm64AppPath, path.join(base, '@vscode', 'ripgrep-universal', 'bin', plat));
		}
	}

	const filesToSkip = [
		'**/CodeResources',
		'**/Credits.rtf',
		'**/policies/{*.mobileconfig,**/*.plist}',
		'**/node_modules/@github/copilot-darwin-x64/**',
		'**/node_modules/@github/copilot-darwin-arm64/**',
		'**/node_modules.asar.unpacked/@github/copilot-darwin-x64/**',
		'**/node_modules.asar.unpacked/@github/copilot-darwin-arm64/**',
		'**/node_modules/@microsoft/copilot-sdk-darwin-x64/**',
		'**/node_modules/@microsoft/copilot-sdk-darwin-arm64/**',
		'**/node_modules.asar.unpacked/@microsoft/copilot-sdk-darwin-x64/**',
		'**/node_modules.asar.unpacked/@microsoft/copilot-sdk-darwin-arm64/**',
		'**/node_modules/@vscode/os-proxy-resolver-darwin-x64/**',
		'**/node_modules/@vscode/os-proxy-resolver-darwin-arm64/**',
		'**/node_modules.asar.unpacked/@vscode/os-proxy-resolver-darwin-x64/**',
		'**/node_modules.asar.unpacked/@vscode/os-proxy-resolver-darwin-arm64/**',
		'**/node_modules/@github/copilot/prebuilds/darwin-x64/**',
		'**/node_modules/@github/copilot/prebuilds/darwin-arm64/**',
		'**/node_modules.asar.unpacked/@github/copilot/prebuilds/darwin-x64/**',
		'**/node_modules.asar.unpacked/@github/copilot/prebuilds/darwin-arm64/**',
		'**/node_modules/@github/copilot/tgrep/bin/darwin-x64/**',
		'**/node_modules/@github/copilot/tgrep/bin/darwin-arm64/**',
		'**/node_modules.asar.unpacked/@github/copilot/tgrep/bin/darwin-x64/**',
		'**/node_modules.asar.unpacked/@github/copilot/tgrep/bin/darwin-arm64/**',
		'**/node_modules/@github/copilot/sdk/tgrep/bin/darwin-x64/**',
		'**/node_modules/@github/copilot/sdk/tgrep/bin/darwin-arm64/**',
		'**/node_modules.asar.unpacked/@github/copilot/sdk/tgrep/bin/darwin-x64/**',
		'**/node_modules.asar.unpacked/@github/copilot/sdk/tgrep/bin/darwin-arm64/**',
		'**/node_modules/@github/copilot/sdk/prebuilds/darwin-x64/**',
		'**/node_modules/@github/copilot/sdk/prebuilds/darwin-arm64/**',
		'**/node_modules/@github/copilot/sdk/ripgrep/bin/darwin-x64/**',
		'**/node_modules/@github/copilot/sdk/ripgrep/bin/darwin-arm64/**',
		'**/node_modules/@vscode/ripgrep-universal/bin/darwin-x64/**',
		'**/node_modules/@vscode/ripgrep-universal/bin/darwin-arm64/**',
		'**/node_modules.asar.unpacked/@vscode/ripgrep-universal/bin/darwin-x64/**',
		'**/node_modules.asar.unpacked/@vscode/ripgrep-universal/bin/darwin-arm64/**',
	];

	await makeUniversalApp({
		x64AppPath,
		arm64AppPath,
		asarPath: asarRelativePath,
		outAppPath,
		force: true,
		mergeASARs: true,
		// Files that are unique to a single arch *inside* the merged `node_modules.asar`.
		// Their on-disk (unpacked) copies are cross-copied between builds above, but the
		// ASAR header still only references the target arch's package, so the merger sees
		// them as arch-unique. Paths here are ASAR-internal (top level, no `node_modules`
		// prefix). Over-covering is harmless: the allowlist is only consulted for files
		// that are actually unique to one arch.
		singleArchFiles,
		x64ArchFiles,
		filesToSkipComparison: (file: string) => {
			for (const expected of filesToSkip) {
				if (minimatch(file, expected)) {
					return true;
				}
			}
			return false;
		}
	});

	const productJson = JSON.parse(fs.readFileSync(productJsonPath, 'utf8'));
	Object.assign(productJson, {
		darwinUniversalAssetId: 'darwin-universal'
	});
	fs.writeFileSync(productJsonPath, JSON.stringify(productJson, null, '\t'));
}

if (import.meta.main) {
	main(process.argv[2]).catch(err => {
		console.error(err);
		process.exit(1);
	});
}

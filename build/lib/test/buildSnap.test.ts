/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, suite, test } from 'node:test';
import { getSnapBase, getSnapcraftConfig } from '../../linux/snapcraftConfig.ts';

const buildScript = path.resolve(import.meta.dirname, '../../azure-pipelines/linux/build-snap.sh');
const launcherScript = path.resolve(import.meta.dirname, '../../../resources/linux/snap/electron-launch');
const snapcraftTemplate = path.resolve(import.meta.dirname, '../../../resources/linux/snap/snapcraft.yaml');
const packageTemplate = path.resolve(import.meta.dirname, '../../azure-pipelines/linux/steps/product-build-linux-package.yml');

suite('Linux Snap packaging', { skip: process.platform !== 'linux' }, () => {
	let root: string;

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-snap-'));
	});

	afterEach(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	function prepareSource(arch: string, base = 'core24'): string {
		const source = path.join(root, '.build', 'linux', 'snap', arch, `code-${arch}`);
		fs.mkdirSync(path.join(source, 'snap'), { recursive: true });
		fs.mkdirSync(path.join(source, 'usr', 'share', 'code'), { recursive: true });
		fs.writeFileSync(path.join(source, 'snap', 'snapcraft.yaml'), `name: code\nbase: ${base}\n`);
		fs.writeFileSync(path.join(source, 'usr', 'share', 'code', 'code'), 'binary');
		return source;
	}

	function installMocks(): string {
		const bin = path.join(root, 'bin');
		fs.mkdirSync(bin);
		fs.writeFileSync(path.join(bin, 'file'), '#!/bin/sh\nprintf "%s\\n" "$TEST_BINARY_INFO"\n', { mode: 0o755 });
		fs.writeFileSync(path.join(bin, 'sudo'), `#!/bin/sh
set -eu
printf '%s\\n' "$@" > "$TEST_DOCKER_ARGS"
`, { mode: 0o755 });
		return bin;
	}

	test('rejects unsupported architectures before packaging', () => {
		const result = spawnSync('bash', [buildScript], {
			cwd: root,
			encoding: 'utf8',
			env: { ...process.env, VSCODE_ARCH: 'armhf', VSCODE_QUALITY: 'insider' }
		});

		assert.deepStrictEqual([result.status, result.stderr.trim()], [1, 'Unsupported Snap architecture: armhf']);
	});

	test('ignores previously built snaps when locating the prepared source', () => {
		const source = prepareSource('arm64');
		fs.writeFileSync(path.join(path.dirname(source), 'code-insider-arm64-123.snap'), 'previous snap');
		const bin = installMocks();
		const result = spawnSync('bash', [buildScript], {
			cwd: root,
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH}`,
				VSCODE_ARCH: 'arm64',
				VSCODE_QUALITY: 'insider',
				TEST_BINARY_INFO: 'ELF 64-bit LSB executable, ARM aarch64',
				TEST_DOCKER_ARGS: path.join(root, 'docker-args'),
				TEST_SNAP_SOURCE: source
			}
		});

		assert.strictEqual(result.status, 0, result.stderr);
	});

	test('rejects a mislabeled arm64 executable', () => {
		const source = prepareSource('arm64');
		const bin = installMocks();
		const argsFile = path.join(root, 'docker-args');
		const result = spawnSync('bash', [buildScript], {
			cwd: root,
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH}`,
				VSCODE_ARCH: 'arm64',
				VSCODE_QUALITY: 'insider',
				TEST_BINARY_INFO: 'ELF 64-bit LSB executable, x86-64',
				TEST_DOCKER_ARGS: argsFile,
				TEST_SNAP_SOURCE: source
			}
		});

		assert.deepStrictEqual([result.status, result.stderr.trim(), fs.existsSync(argsFile)], [
			1,
			'The prepared code executable is not aarch64: ELF 64-bit LSB executable, x86-64',
			false
		]);
	});

	test('rejects a base that does not match the requested base', () => {
		const source = prepareSource('arm64');
		fs.writeFileSync(path.join(source, 'snap', 'snapcraft.yaml'), 'name: code\nbase: core22\n');
		const result = spawnSync('bash', [buildScript], {
			cwd: root,
			encoding: 'utf8',
			env: { ...process.env, VSCODE_ARCH: 'arm64', VSCODE_QUALITY: 'insider', VSCODE_SNAP_BASE: 'core24' }
		});

		assert.deepStrictEqual([result.status, result.stderr.trim()], [1, 'The prepared Snap uses core22, but VSCODE_SNAP_BASE is core24.']);
	});

	test('rejects unsupported bases in the prepared manifest', () => {
		const source = prepareSource('arm64');
		fs.writeFileSync(path.join(source, 'snap', 'snapcraft.yaml'), 'name: code\nbase: core20\n');
		const result = spawnSync('bash', [buildScript], {
			cwd: root,
			encoding: 'utf8',
			env: { ...process.env, VSCODE_ARCH: 'arm64', VSCODE_QUALITY: 'insider' }
		});

		assert.deepStrictEqual([result.status, result.stderr.trim()], [1, 'Unsupported Snap base in the prepared package: core20']);
	});

	for (const base of ['core22', 'core24', 'core26']) {
		for (const [arch, multiarch] of [['amd64', 'x86_64-linux-gnu'], ['arm64', 'aarch64-linux-gnu']]) {
			test(`initializes a ${base} ${arch} snap through the matching helpers`, () => {
				const snap = path.join(root, 'snap', 'code', 'current');
				const snapBase = path.join(root, 'snap', base, 'current');
				const data = path.join(root, 'data');
				const common = path.join(root, 'common');
				const runtime = path.join(root, 'runtime');
				const baseLib = path.join(snapBase, 'usr', 'lib', multiarch);
				const snapLib = path.join(snap, 'usr', 'lib', multiarch);
				const loader = base === 'core22'
					? path.join(baseLib, arch === 'amd64' ? 'ld-linux-x86-64.so.2' : 'ld-linux-aarch64.so.1')
					: path.join(snapBase, 'usr', 'bin', 'ld.so');
				const gtkHelper = path.join(snapLib, base === 'core22' ? 'libgtk-3-0' : 'libgtk-3-0t64', 'gtk-query-immodules-3.0');
				const trace = path.join(root, 'trace');
				const helpers = [path.join(baseLib, 'glib-2.0', 'gio-querymodules'), path.join(baseLib, 'glib-2.0', 'glib-compile-schemas')];
				for (const dir of [path.join(snap, 'meta'), data, common, runtime, path.dirname(loader), path.dirname(gtkHelper), path.dirname(helpers[0]), path.join(snap, 'usr', 'share', 'glib-2.0', 'schemas')]) {
					fs.mkdirSync(dir, { recursive: true });
				}
				fs.writeFileSync(path.join(snap, 'meta', 'snap.yaml'), `name: code\nbase: ${base}\n`);
				fs.writeFileSync(path.join(snap, 'usr', 'share', 'glib-2.0', 'schemas', 'test.xml'), '<schemalist/>');
				for (const helper of helpers) {
					fs.writeFileSync(helper, '');
				}
				fs.writeFileSync(loader, '#!/bin/sh\nprintf "glib:%s:%s:%s\\n" "$0" "$2" "$3" >> "$TEST_TRACE"\n', { mode: 0o755 });
				fs.writeFileSync(gtkHelper, '#!/bin/sh\nprintf "gtk:%s\\n" "$0" >> "$TEST_TRACE"\n', { mode: 0o755 });
				const entryPoint = path.join(root, 'entrypoint');
				fs.writeFileSync(entryPoint, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
				// Redirect only the base mount into the fixture; the rest is the real launcher.
				const launcher = fs.readFileSync(launcherScript, 'utf8');
				const fixtureLauncher = launcher.replace('snap_base="/snap/$SNAP_BASE/current"', `snap_base="${path.join(root, 'snap')}/$SNAP_BASE/current"`);
				assert.notStrictEqual(fixtureLauncher, launcher);
				const fixturePath = path.join(root, 'electron-launch');
				fs.writeFileSync(fixturePath, fixtureLauncher);
				const result = spawnSync('bash', [fixturePath, entryPoint], {
					encoding: 'utf8',
					env: {
						...process.env,
						SNAP: snap,
						SNAP_USER_DATA: data,
						SNAP_USER_COMMON: common,
						SNAP_VERSION: 'test',
						SNAP_DESKTOP_LAST_REVISION: '',
						SNAP_ARCH: arch,
						XDG_RUNTIME_DIR: runtime,
						XDG_DATA_HOME: path.join(root, 'home'),
						XDG_DATA_DIRS: path.join(snap, 'usr', 'share'),
						DISABLE_WAYLAND: '',
						TEST_TRACE: trace,
					}
				});
				assert.strictEqual(result.status, 0, result.stderr);
				assert.deepStrictEqual(fs.readFileSync(trace, 'utf8').trim().split('\n').sort(), [
					...helpers.map(helper => `glib:${loader}:${snapLib}:${baseLib}:${helper}`),
					`gtk:${gtkHelper}`,
				].sort());
			});

			test(`starts a ${base} ${arch} snap through the desktop launcher`, () => {
				const snap = path.join(root, 'snap');
				const data = path.join(root, 'data');
				const common = path.join(root, 'common');
				const runtime = path.join(root, 'runtime');
				for (const dir of [path.join(snap, 'meta'), data, common, runtime]) {
					fs.mkdirSync(dir, { recursive: true });
				}
				fs.writeFileSync(path.join(snap, 'meta', 'snap.yaml'), `name: code\nbase: ${base}\n`);
				fs.writeFileSync(path.join(data, '.last_revision'), 'SNAP_DESKTOP_LAST_REVISION=test\n');
				const entryPoint = path.join(root, 'entrypoint');
				fs.writeFileSync(entryPoint, '#!/bin/sh\nprintf "%s\\n" "$SNAP_LAUNCHER_ARCH_TRIPLET" "$1"\n', { mode: 0o755 });

				const result = spawnSync('bash', [launcherScript, entryPoint], {
					encoding: 'utf8',
					env: {
						...process.env,
						SNAP: snap,
						SNAP_USER_DATA: data,
						SNAP_USER_COMMON: common,
						SNAP_VERSION: 'test',
						SNAP_ARCH: arch,
						XDG_RUNTIME_DIR: runtime,
						DISABLE_WAYLAND: '',
					}
				});

				assert.deepStrictEqual([result.status, result.stdout.trim()], [0, multiarch]);
			});
		}
	}

	test('rejects unrecognized snap bases in the launcher', () => {
		const snap = path.join(root, 'snap');
		fs.mkdirSync(path.join(snap, 'meta'), { recursive: true });
		fs.writeFileSync(path.join(snap, 'meta', 'snap.yaml'), 'base: core20\n');
		const result = spawnSync('bash', [launcherScript], {
			encoding: 'utf8',
			env: { ...process.env, SNAP: snap }
		});

		assert.deepStrictEqual([result.status, result.stderr.trim()], [1, 'Unsupported VS Code snap base: core20']);
	});

	test('reports missing installed snap metadata', () => {
		const snap = path.join(root, 'snap');
		const result = spawnSync('bash', [launcherScript], {
			encoding: 'utf8',
			env: { ...process.env, SNAP: snap }
		});

		assert.deepStrictEqual([result.status, result.stderr.trim()], [1, `Cannot read VS Code snap metadata: ${snap}/meta/snap.yaml`]);
	});

	test('uses core24 by default and rejects unsupported build bases', () => {
		assert.strictEqual(getSnapBase(undefined), 'core24');
		assert.throws(() => getSnapBase('core20'), /Unsupported Snap base: core20/);
		assert.throws(() => getSnapcraftConfig('riscv64', 'core24'), /Unsupported Snap architecture: riscv64/);
	});

	test('pins the privileged ARM64 emulation image', () => {
		const template = fs.readFileSync(packageTemplate, 'utf8');
		assert.deepStrictEqual({
			pinned: template.includes('vscodehub.azurecr.io/multiarch/qemu-user-static@sha256:fe60359c92e86a43cc87b3d906006245f77bfc0565676b80004cc666e4feb9f0'),
			mutableTag: template.includes('qemu-user-static:latest')
		}, { pinned: true, mutableTag: false });
	});

	test('suppresses the same Snap credential scan artifacts for x64 and arm64', () => {
		const file = path.resolve(import.meta.dirname, '../../azure-pipelines/config/CredScanSuppressions.json');
		const config = JSON.parse(fs.readFileSync(file, 'utf8')) as { suppressions: { file: string[] }[] };
		const files = config.suppressions.flatMap(suppression => suppression.file);
		const x64 = files.filter(file => file.startsWith('.build/linux/snap/x64/'));
		const arm64 = files.filter(file => file.startsWith('.build/linux/snap/arm64/'));
		assert.strictEqual(x64.length, 36);
		assert.deepStrictEqual(arm64.sort(), x64.map(file => file.replace('/snap/x64/', '/snap/arm64/').replace(/-x64\//, '-arm64/')).sort());
	});

	test('routes both Snap architectures through the Linux sign jobs', () => {
		const root = fs.readFileSync(path.resolve(import.meta.dirname, '../../azure-pipelines/product-build.yml'), 'utf8');
		const template = fs.readFileSync(path.resolve(import.meta.dirname, '../../azure-pipelines/product-build-template.yml'), 'utf8');
		const variables = fs.readFileSync(path.resolve(import.meta.dirname, '../../azure-pipelines/product-build-variables.yml'), 'utf8');
		const jobs = fs.readFileSync(path.resolve(import.meta.dirname, '../../azure-pipelines/linux/product-build-linux.yml'), 'utf8');
		const packageSteps = fs.readFileSync(packageTemplate, 'utf8');
		const stageFlag = 'or(eq(parameters.VSCODE_BUILD_LINUX_ARM64, true), eq(parameters.VSCODE_BUILD_LINUX_SNAP, true))';
		const baseParameter = 'VSCODE_SNAP_BASE: ${{ parameters.VSCODE_SNAP_BASE }}';
		const snapFlag = 'VSCODE_BUILD_LINUX_SNAP: ${{ parameters.VSCODE_BUILD_LINUX_SNAP }}';

		assert.deepStrictEqual({
			mainArm64Stage: root.includes(stageFlag),
			sharedArm64Stage: variables.includes(stageFlag),
			mainProductStages: ['linux/product-build-linux.yml@self', baseParameter, snapFlag].every(value => root.split(value).length >= 3),
			templateProductStages: ['linux/product-build-linux.yml@self', baseParameter, snapFlag].every(value => template.split(value).length >= 3),
			signJob: jobs.includes(baseParameter) && jobs.includes(snapFlag) && jobs.includes('product-build-linux-package.yml@self'),
			packageSteps: packageSteps.includes(baseParameter) && packageSteps.includes('Build snap package')
		}, {
			mainArm64Stage: true,
			sharedArm64Stage: true,
			mainProductStages: true,
			templateProductStages: true,
			signJob: true,
			packageSteps: true
		});
	});

	test('extracts OpenSSL after preparing the Snap source', () => {
		const packageSteps = fs.readFileSync(packageTemplate, 'utf8');
		const prepare = packageSteps.indexOf('pnpm run gulp "vscode-linux-$(VSCODE_ARCH)-prepare-snap"');
		const extract = packageSteps.indexOf('tar -xzf $(Build.ArtifactStagingDirectory)/vscode-internal-openssl-prebuilt-0.0.11.tgz');
		const pack = packageSteps.indexOf('./build/azure-pipelines/linux/build-snap.sh');
		assert.ok(prepare >= 0 && prepare < extract && extract < pack);
	});

	test('prevents publishing and releasing core22 product builds', () => {
		const root = fs.readFileSync(path.resolve(import.meta.dirname, '../../azure-pipelines/product-build.yml'), 'utf8');
		const sharedVariables = fs.readFileSync(path.resolve(import.meta.dirname, '../../azure-pipelines/product-build-variables.yml'), 'utf8');
		const template = fs.readFileSync(path.resolve(import.meta.dirname, '../../azure-pipelines/product-build-template.yml'), 'utf8');
		const gate = 'or(eq(parameters.VSCODE_BUILD_LINUX_SNAP, false), eq(parameters.VSCODE_SNAP_BASE, \'core24\'))';

		assert.deepStrictEqual({
			productPublish: root.includes(`value: \${{ and(eq(variables.VSCODE_PRIVILEGED_CONNECTIONS, true), eq(parameters.VSCODE_PUBLISH, true), ${gate}) }}`),
			sharedPublish: sharedVariables.includes(`value: \${{ and(eq(parameters.VSCODE_PUBLISH, true), eq(variables.VSCODE_CIBUILD, false), ${gate}) }}`),
			rejectProductPublish: root.includes('Core22 Snap builds require VSCODE_PUBLISH=false and VSCODE_RELEASE=false.'),
			rejectTemplatePublish: template.includes('Core22 Snap builds require VSCODE_PUBLISH=false and VSCODE_RELEASE=false.'),
			templatePublish: template.includes(`if eq(variables['VSCODE_PUBLISH'], true)`),
			templateRelease: template.includes(`if and(parameters.VSCODE_RELEASE, eq(variables.VSCODE_PUBLISH, true), ${gate}`)
		}, {
			productPublish: true,
			sharedPublish: true,
			rejectProductPublish: true,
			rejectTemplatePublish: true,
			templatePublish: true,
			templateRelease: true
		});
	});

	test('selects staged desktop libraries for each Ubuntu base', () => {
		const packages = (base: 'core22' | 'core24' | 'core26') => {
			const { asound, atkBridge, atk, atspi, curl, glib, gtk, glut, decorGtk, pipewire } = getSnapcraftConfig('arm64', base);
			return [asound, atkBridge, atk, atspi, curl, glib, gtk, glut, decorGtk, pipewire];
		};
		const t64Packages = ['libasound2t64', 'libatk-bridge2.0-0t64', 'libatk1.0-0t64', 'libatspi2.0-0t64', 'libcurl4t64', 'libglib2.0-0t64', 'libgtk-3-0t64', 'libglut3.12', '      - libdecor-0-plugin-1-gtk\n', 'libpipewire-0.3-0t64'];

		assert.deepStrictEqual({
			core22: packages('core22'),
			core24: packages('core24'),
			core26: packages('core26')
		}, {
			core22: ['libasound2', 'libatk-bridge2.0-0', 'libatk1.0-0', 'libatspi2.0-0', 'libcurl4', 'libglib2.0-0', 'libgtk-3-0', 'freeglut3', '', 'libpipewire-0.3-0'],
			core24: t64Packages,
			core26: t64Packages
		});
	});

	test('replaces every Snapcraft template token during preparation', () => {
		const gulpfile = fs.readFileSync(path.resolve(import.meta.dirname, '../../gulpfile.vscode.linux.ts'), 'utf8');
		const tokens = new Set(fs.readFileSync(snapcraftTemplate, 'utf8').match(/@@[A-Z_]+@@/g));
		assert.deepStrictEqual([...tokens].filter(token => !gulpfile.includes(`replace('${token}'`)), []);
	});

	test('requires native Ubuntu 26.04 and matching architecture for core26', () => {
		const source = prepareSource('arm64', 'core26');
		const bin = installMocks();
		fs.writeFileSync(path.join(bin, 'dpkg'), '#!/bin/sh\nprintf "amd64\\n"\n', { mode: 0o755 });
		const result = spawnSync('bash', [buildScript], {
			cwd: root,
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH}`,
				VSCODE_ARCH: 'arm64',
				VSCODE_QUALITY: 'insider',
				VSCODE_SNAP_BASE: 'core26',
				TEST_BINARY_INFO: 'ELF 64-bit LSB executable, ARM aarch64',
				TEST_DOCKER_ARGS: path.join(root, 'docker-args'),
				TEST_SNAP_SOURCE: source
			}
		});

		assert.deepStrictEqual([result.status, result.stderr.trim()], [1, 'core26 Snap builds require native Ubuntu 26.04 on arm64.']);
	});

	for (const base of ['core22', 'core24', 'core26']) {
		for (const [arch, snapArch] of [['x64', 'amd64'], ['arm64', 'arm64']]) {
			test(`generates a ${base} manifest for ${snapArch}`, () => {
				const config = getSnapcraftConfig(arch, getSnapBase(base));
				const template = fs.readFileSync(snapcraftTemplate, 'utf8');
				const replacements = {
					'@@NAME@@': 'code',
					'@@VERSION@@': '12345678',
					'@@ARCHITECTURES@@': config.architectures,
					'@@SNAP_BASE@@': config.base,
					'@@MULTIARCH@@': config.multiarch,
					'@@LIBASOUND@@': config.asound,
					'@@LIBATK_BRIDGE@@': config.atkBridge,
					'@@LIBATK@@': config.atk,
					'@@LIBATSPI@@': config.atspi,
					'@@LIBCURL@@': config.curl,
					'@@LIBGLUT@@': config.glut,
					'@@LIBGLIB@@': config.glib,
					'@@LIBGTK@@': config.gtk,
					'@@LIBDECOR_GTK@@': config.decorGtk,
					'@@LIBPIPEWIRE@@': config.pipewire,
				};
				const manifest = Object.entries(replacements).reduce((text, [token, value]) => text.replaceAll(token, value), template);

				assert.deepStrictEqual({
					base: config.base,
					architecture: manifest.match(/^(?:architectures:\n  - \w+|platforms:\n  \w+:\n    build-on: \[\w+\]\n    build-for: \[\w+\])/m)?.[0],
					unresolvedTokens: manifest.match(/@@[A-Z_]+@@/g),
					packages: [config.asound, config.atkBridge, config.atk, config.atspi, config.curl, config.glib, config.gtk]
						.every(pkg => manifest.includes(`      - ${pkg}\n`)),
					rpath: manifest.includes(`/snap/${base}/current/lib/${config.multiarch}`),
				}, {
					base,
					architecture: base === 'core22'
						? `architectures:\n  - ${snapArch}`
						: `platforms:\n  ${snapArch}:\n    build-on: [${snapArch}]\n    build-for: [${snapArch}]`,
					unresolvedTokens: null,
					packages: true,
					rpath: true,
				});
			});
		}
	}

	for (const base of ['core22', 'core24']) {
		for (const [arch, snapArch, binaryInfo] of [
			['x64', 'amd64', 'ELF 64-bit LSB executable, x86-64'],
			['arm64', 'arm64', 'ELF 64-bit LSB executable, ARM aarch64']
		]) {
			test(`uses a matching ${base} ${arch} builder`, () => {
				const source = prepareSource(arch, base);
				const bin = installMocks();
				const argsFile = path.join(root, 'docker-args');
				const result = spawnSync('bash', [buildScript], {
					cwd: root,
					encoding: 'utf8',
					env: {
						...process.env,
						PATH: `${bin}:${process.env.PATH}`,
						VSCODE_ARCH: arch,
						VSCODE_QUALITY: 'insider',
						VSCODE_SNAP_BASE: base,
						TEST_BINARY_INFO: binaryInfo,
						TEST_DOCKER_ARGS: argsFile,
						TEST_SNAP_SOURCE: source
					}
				});

				assert.strictEqual(result.status, 0, result.stderr);
				const args = fs.readFileSync(argsFile, 'utf8');
				const image = base === 'core22'
					? 'ghcr.io/canonical/snapcraft:9_core22@sha256:0eaca5095427dd9e13a1a31d1da4bd89e33568df00dfdd765b8164f1a8bc4500'
					: arch === 'x64'
						? 'vscodehub.azurecr.io/vscode-linux-build-agent:snapcraft-x64@sha256:a6f7a226c224c732e590707c03b838d4e55bc38fd6d30dee774bdf151aa334e2'
						: 'ghcr.io/canonical/snapcraft:9_core24@sha256:cbbfaf9a1efb900d089fd0aa9d1dd158ee82439986c24c221a3d7c21c80e792b';
				assert.deepStrictEqual({
					platform: args.includes(`--platform\nlinux/${snapArch}\n`),
					builder: args.includes(image),
					crossBuild: args.includes('--target-arch')
				}, { platform: true, builder: true, crossBuild: false });
			});
		}
	}
});

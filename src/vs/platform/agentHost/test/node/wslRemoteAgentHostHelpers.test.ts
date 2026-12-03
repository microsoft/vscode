/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TelemetryConfiguration } from '../../../telemetry/common/telemetry.js';
import {
	buildLatestServerVersionUrl,
	buildServerDownloadUrl,
	composeAgentHostBootstrapScript,
	composeDistroProbeScript,
	composeServerInstallScript,
	decodeWslOutput,
	getRemoteServerCacheFolderName,
	getServerDownloadArtifact,
	parseDistroProbe,
	parseRunningDistros,
	parseWslListVerbose,
} from '../../node/wslRemoteAgentHostHelpers.js';

suite('WSL Remote Agent Host Helpers', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('parseWslListVerbose', () => {
		// Build a verbose-list output from a structured row description so
		// the test cases stay readable. The whitespace shape mirrors what
		// `wsl.exe --list --verbose` emits in practice (default marker is
		// `* ` at column 0; the data columns are space-padded).
		function row(opts: { name: string; state: string; version: number; isDefault?: boolean }): string {
			const marker = opts.isDefault ? '* ' : '  ';
			return `${marker}${opts.name.padEnd(24, ' ')}${opts.state.padEnd(16, ' ')}${opts.version}`;
		}

		test('parses a representative listing end-to-end', () => {
			const output = [
				'\uFEFF  NAME                    STATE           VERSION',
				row({ name: 'Ubuntu', state: 'Running', version: 2, isDefault: true }),
				row({ name: 'Debian', state: 'Stopped', version: 2 }),
				row({ name: 'Ubuntu 22.04', state: 'Running', version: 2 }),
				row({ name: 'Legacy', state: 'Stopped', version: 1 }),
				row({ name: 'docker-desktop', state: 'Running', version: 2 }),
				row({ name: 'docker-desktop-data', state: 'Running', version: 2 }),
				'',
				'',
			].join('\r\n');

			assert.deepStrictEqual(parseWslListVerbose(output), [
				{ name: 'Ubuntu', isDefault: true, isRunning: true, version: 2 },
				{ name: 'Debian', isDefault: false, isRunning: false, version: 2 },
				{ name: 'Ubuntu 22.04', isDefault: false, isRunning: true, version: 2 },
			]);
		});

		test('tolerates LF-only line endings and missing BOM', () => {
			const output = [
				'  NAME                    STATE           VERSION',
				row({ name: 'Ubuntu', state: 'Running', version: 2, isDefault: true }),
			].join('\n');

			assert.deepStrictEqual(parseWslListVerbose(output), [
				{ name: 'Ubuntu', isDefault: true, isRunning: true, version: 2 },
			]);
		});

		test('returns empty for empty input', () => {
			assert.deepStrictEqual(parseWslListVerbose(''), []);
		});
	});

	suite('parseRunningDistros', () => {
		test('parses a representative running list end-to-end', () => {
			assert.deepStrictEqual(
				parseRunningDistros('\uFEFFUbuntu\r\nUbuntu 22.04\r\nDebian\r\n\r\n'),
				['Ubuntu', 'Ubuntu 22.04', 'Debian'],
			);
		});

		test('returns empty for empty input', () => {
			assert.deepStrictEqual(parseRunningDistros(''), []);
		});
	});

	suite('decodeWslOutput', () => {
		test('decodes UTF-8 input', () => {
			assert.strictEqual(decodeWslOutput(Buffer.from('Hello, WSL!\n', 'utf8')), 'Hello, WSL!\n');
		});

		test('strips UTF-8 BOM', () => {
			assert.strictEqual(
				decodeWslOutput(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Ubuntu', 'utf8')])),
				'Ubuntu',
			);
		});

		test('decodes UTF-16LE input with BOM', () => {
			const text = 'There is no distribution with the supplied name.';
			const buffer = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
			assert.strictEqual(decodeWslOutput(buffer), text);
		});

		test('detects null-padded UTF-16LE without BOM via heuristic', () => {
			const text = 'WSL is not running';
			assert.strictEqual(decodeWslOutput(Buffer.from(text, 'utf16le')), text);
		});

		test('returns empty string for empty buffer', () => {
			assert.strictEqual(decodeWslOutput(Buffer.alloc(0)), '');
		});
	});

	suite('parseDistroProbe', () => {
		test('parses musl, missing libraries, pre-install capabilities, installed servers and a CLI that does not run, ignoring unrelated output', () => {
			assert.deepStrictEqual({
				alpine: parseDistroProbe('os=Linux\r\narch=x86_64\nlibc=musl\nmissing=libstdc++.so.6\nmissing=libgcc_s.so.1\napk=yes\nflock=yes\n'),
				ubuntu: parseDistroProbe('note: profile output\nos=Linux\narch=aarch64\nlibc=\nmusl_loader=yes\ncustom_update_url=yes\ncli=ok\nserver=Insiders-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n'),
			}, {
				alpine: { unameS: 'Linux', unameM: 'x86_64', libc: 'musl', cliRunnable: false, missingLibraries: ['libstdc++.so.6', 'libgcc_s.so.1'], hasApk: true, hasFlock: true, hasMuslLoaderOnGnu: false, hasCustomUpdateUrl: false, installedServers: [] },
				ubuntu: { unameS: 'Linux', unameM: 'aarch64', libc: '', cliRunnable: true, missingLibraries: [], hasApk: false, hasFlock: false, hasMuslLoaderOnGnu: true, hasCustomUpdateUrl: true, installedServers: ['Insiders-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] },
			});
		});
	});

	suite('server download and install helpers', () => {
		test('maps Linux and Alpine platforms to update-service headless server artifacts', () => {
			assert.deepStrictEqual({
				linuxX64: getServerDownloadArtifact('linux', 'x64'),
				linuxArm64: getServerDownloadArtifact('linux', 'arm64'),
				alpineX64: getServerDownloadArtifact('alpine', 'x64'),
				alpineArm64: getServerDownloadArtifact('alpine', 'arm64'),
				armhf: getServerDownloadArtifact('linux', 'armhf'),
			}, {
				linuxX64: 'server-linux-x64',
				linuxArm64: 'server-linux-arm64',
				alpineX64: 'server-linux-alpine',
				alpineArm64: 'server-alpine-arm64',
				armhf: undefined,
			});
		});

		test('builds server download URLs, latest version URLs, and CLI cache folder names', () => {
			const commit = 'a'.repeat(40);
			assert.deepStrictEqual({
				downloadUrl: buildServerDownloadUrl('server-linux-x64', 'stable', commit),
				latestUrl: buildLatestServerVersionUrl('server-linux-alpine', 'insider'),
				stableFolder: getRemoteServerCacheFolderName('stable', commit),
				insiderFolder: getRemoteServerCacheFolderName('insider', commit),
				explorationFolder: getRemoteServerCacheFolderName('exploration', commit),
			}, {
				downloadUrl: `https://update.code.visualstudio.com/commit:${commit}/server-linux-x64/stable`,
				latestUrl: 'https://update.code.visualstudio.com/api/latest/server-linux-alpine/insider',
				stableFolder: `Stable-${commit}`,
				insiderFolder: `Insiders-${commit}`,
				explorationFolder: `Exploration-${commit}`,
			});
		});

		test('composes distro probe and server install scripts targeting the CLI server cache', () => {
			const commit = 'b'.repeat(40);
			const probeScript = composeDistroProbeScript(`~/.vscode-server/code-${commit}`, '.vscode-server');
			const installScript = composeServerInstallScript('.vscode-server', 'stable', commit);

			assert.ok(probeScript.includes('case "$d" in *.staging-*) continue ;; esac'));
			assert.ok(probeScript.includes('grep -qF "\\"$name\\"" ~/.vscode-server/cli/servers/lru.json'));
			assert.ok(probeScript.includes('if command -v flock >/dev/null 2>&1; then echo flock=yes; fi'));
			assert.ok(probeScript.includes('if [ -n "${VSCODE_CLI_UPDATE_URL:-}" ]; then echo custom_update_url=yes; fi'));
			assert.ok(installScript.includes('servers_dir=~/.vscode-server/cli/servers'));
			assert.ok(installScript.includes(`cache_name='Stable-${commit}'`));
			assert.ok(installScript.includes('command -v flock >/dev/null 2>&1'));
			assert.ok(installScript.includes('rm -rf -- "$servers_dir/$cache_name.staging-"*'));
			assert.ok(installScript.includes('staging=$(mktemp -d "$servers_dir/$cache_name.staging-XXXXXX")'));
			assert.ok(installScript.includes('if [ -d "$target/server" ]; then ensure_lru; exit 0; fi'));
			assert.ok(installScript.includes('mv -T "$staging" "$target"'));
			assert.ok(installScript.includes(`'['*']')`));
		});
	});

	suite('composeAgentHostBootstrapScript', () => {
		test('propagates telemetry disablement to the WSL agent host', () => {
			const commit = 'a'.repeat(40);
			const script = composeAgentHostBootstrapScript({
				serverDataFolderName: '.vscode-server',
				quality: 'stable',
				commit,
				telemetryLevel: TelemetryConfiguration.OFF,
			});

			assert.ok(script.endsWith(`exec ~/.vscode-server/code-${commit} --cli-data-dir ~/.vscode-server/cli --telemetry-level off agent host --port 0 --server-data-dir ~/.vscode-server --idle-timeout 300`));
		});

		test('exports telemetry disablement for a custom command', () => {
			const script = composeAgentHostBootstrapScript({
				serverDataFolderName: '.vscode-server',
				quality: 'stable',
				commit: undefined,
				telemetryLevel: TelemetryConfiguration.OFF,
				remoteAgentHostCommand: './start-agent-host',
			});

			assert.strictEqual(script, 'export VSCODE_AGENT_HOST_TELEMETRY_LEVEL=off && ./start-agent-host');
		});
	});
});

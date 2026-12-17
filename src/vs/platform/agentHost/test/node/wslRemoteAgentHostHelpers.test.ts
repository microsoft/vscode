/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TelemetryConfiguration } from '../../../telemetry/common/telemetry.js';
import {
	composeAgentHostBootstrapScript,
	decodeWslOutput,
	getAgentHostResponseErrorMessage,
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
		test('parses musl, missing libraries and a CLI that does not run, ignoring unrelated output', () => {
			assert.deepStrictEqual({
				alpine: parseDistroProbe('os=Linux\r\narch=x86_64\nlibc=musl\nmissing=libstdc++.so.6\nmissing=libgcc_s.so.1\napk=yes\n'),
				ubuntu: parseDistroProbe('note: profile output\nos=Linux\narch=aarch64\nlibc=\ncli=ok\n'),
			}, {
				alpine: { unameS: 'Linux', unameM: 'x86_64', libc: 'musl', cliRunnable: false, missingLibraries: ['libstdc++.so.6', 'libgcc_s.so.1'], hasApk: true },
				ubuntu: { unameS: 'Linux', unameM: 'aarch64', libc: '', cliRunnable: true, missingLibraries: [], hasApk: false },
			});
		});
	});

	suite('getAgentHostResponseErrorMessage', () => {
		test('explains missing and outdated libraries from the server\'s error output, and shows other responses verbatim', () => {
			const exited = 'The agent host server failed to start: it exited before it was ready (exit status: 127). Error output:\n';
			const node = '/root/.vscode-server/cli/servers/Insiders-a1b2c3/server/node';
			const message = (body: string, statusCode: number | undefined = 503) => getAgentHostResponseErrorMessage('Alpine', statusCode, body);
			assert.deepStrictEqual({
				muslOutdatedLibstdcxx: message(`${exited}Error relocating ${node}: _ZNSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEE15_M_replace_coldEPcmPKcmm: symbol not found\nError relocating ${node}: _ZSt21ios_base_library_initv: symbol not found`),
				muslOutdatedUnknownLibrary: message(`${exited}Error relocating ${node}: uv_library_init: symbol not found`),
				muslMissing: message(`${exited}Error loading shared library libstdc++.so.6: No such file or directory (needed by ${node})`),
				glibcOutdatedLibstdcxx: message(`${exited}${node}: /lib/x86_64-linux-gnu/libstdc++.so.6: version \`GLIBCXX_3.4.30' not found (required by ${node})`),
				glibcOutdated: message(`${exited}${node}: /lib64/libc.so.6: version 'GLIBC_2.28' not found (required by ${node})`),
				glibcOutdatedLibgcc: message(`${exited}${node}: /lib/x86_64-linux-gnu/libgcc_s.so.1: version \`GCC_12.0.0' not found (required by ${node})`),
				glibcUndefinedSymbol: message(`${exited}${node}: symbol lookup error: ${node}: undefined symbol: _ZNKSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEE4findEPKcmm`),
				glibcMissing: message(`${exited}${node}: error while loading shared libraries: libatomic.so.1: cannot open shared object file: No such file or directory`),
				glibcUnreadable: message(`${exited}${node}: error while loading shared libraries: libatomic.so.1: cannot open shared object file: Permission denied`),
				otherFailure: message(`${exited}node:internal/modules/cjs/loader:1228\n  throw err;\nError: Cannot find module 'server-main.js'`),
				otherStatus: message('Unauthorized\n', 401),
				empty: message('', 502),
			}, {
				muslOutdatedLibstdcxx: 'The VS Code server can\'t run in \'Alpine\' because the distribution\'s libstdc++ is too old (_ZNSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEE15_M_replace_coldEPcmPKcmm not found). Update the distribution\'s packages, upgrading to a newer release if needed, then connect again.',
				muslOutdatedUnknownLibrary: 'The VS Code server can\'t run in \'Alpine\' because the distribution\'s system libraries are too old (uv_library_init not found). Update the distribution\'s packages, upgrading to a newer release if needed, then connect again.',
				muslMissing: 'The VS Code server can\'t run in \'Alpine\' because libstdc++.so.6 is missing. Install the package that provides it in the distribution as root, then connect again.',
				glibcOutdatedLibstdcxx: 'The VS Code server can\'t run in \'Alpine\' because the distribution\'s libstdc++ is too old (GLIBCXX_3.4.30 not found). Update the distribution\'s packages, upgrading to a newer release if needed, then connect again.',
				glibcOutdated: 'The VS Code server can\'t run in \'Alpine\' because the distribution\'s glibc is too old (GLIBC_2.28 not found). Update the distribution\'s packages, upgrading to a newer release if needed, then connect again.',
				glibcOutdatedLibgcc: 'The VS Code server can\'t run in \'Alpine\' because the distribution\'s libgcc is too old (GCC_12.0.0 not found). Update the distribution\'s packages, upgrading to a newer release if needed, then connect again.',
				glibcUndefinedSymbol: 'The VS Code server can\'t run in \'Alpine\' because the distribution\'s libstdc++ is too old (_ZNKSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEE4findEPKcmm not found). Update the distribution\'s packages, upgrading to a newer release if needed, then connect again.',
				glibcMissing: 'The VS Code server can\'t run in \'Alpine\' because libatomic.so.1 is missing. Install the package that provides it in the distribution as root, then connect again.',
				glibcUnreadable: `The agent host in 'Alpine' responded with HTTP 503: ${exited}${node}: error while loading shared libraries: libatomic.so.1: cannot open shared object file: Permission denied`,
				otherFailure: `The agent host in 'Alpine' responded with HTTP 503: ${exited}node:internal/modules/cjs/loader:1228\n  throw err;\nError: Cannot find module 'server-main.js'`,
				otherStatus: 'The agent host in \'Alpine\' responded with HTTP 401: Unauthorized',
				empty: 'The agent host in \'Alpine\' responded with HTTP 502.',
			});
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

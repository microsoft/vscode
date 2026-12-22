/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual } from 'assert';
import { spawn } from 'child_process';
import { isWindows } from '../../common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';
import { JS_FILENAME_PATTERN, listChildCommands } from '../../node/ps.js';

suite('Process Utils', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	(isWindows ? suite.skip : suite)('listChildCommands', () => {

		async function withShell(script: string, readyLines: number, run: (pid: number) => Promise<void>): Promise<void> {
			const shell = spawn('/bin/sh', ['-c', script], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
			try {
				let output = '';
				for await (const chunk of shell.stdout) {
					output += chunk;
					if (output.split('\n').length > readyLines) {
						break;
					}
				}
				await run(shell.pid!);
			} finally {
				process.kill(-shell.pid!, 'SIGKILL');
			}
		}

		test('should list direct children without their descendants', () => {
			const child = `/bin/sh -c 'echo ready; sleep 100; exit'`;
			return withShell(`${child} first & ${child} second & wait`, 2, async pid => {
				deepStrictEqual((await listChildCommands(pid)).sort(), [
					'/bin/sh -c echo ready; sleep 100; exit first',
					'/bin/sh -c echo ready; sleep 100; exit second'
				]);
			});
		});

		test('should return nothing for a process without children', () => withShell('echo ready; exec sleep 100', 1, async pid => {
			deepStrictEqual(await listChildCommands(pid), []);
		}));
	});

	suite('JS file regex', () => {

		function findJsFiles(cmd: string): string[] {
			const matches: string[] = [];
			let match;
			while ((match = JS_FILENAME_PATTERN.exec(cmd)) !== null) {
				matches.push(match[0]);
			}
			return matches;
		}

		test('should match simple .js files', () => {
			deepStrictEqual(findJsFiles('node bootstrap.js'), ['bootstrap.js']);
		});

		test('should match multiple .js files', () => {
			deepStrictEqual(findJsFiles('node server.js --require helper.js'), ['server.js', 'helper.js']);
		});

		test('should match .js files with hyphens', () => {
			deepStrictEqual(findJsFiles('node my-script.js'), ['my-script.js']);
		});

		test('should not match .json files', () => {
			deepStrictEqual(findJsFiles('cat package.json'), []);
		});

		test('should not match .js prefix in .json extension (regression test for \\b fix)', () => {
			// Without the \b word boundary, the regex would incorrectly match "package.js" from "package.json"
			deepStrictEqual(findJsFiles('node --config tsconfig.json'), []);
			deepStrictEqual(findJsFiles('eslint.json'), []);
		});

		test('should not match .jsx files', () => {
			deepStrictEqual(findJsFiles('node component.jsx'), []);
		});

		test('should match .js but not .json in same command', () => {
			deepStrictEqual(findJsFiles('node app.js --config settings.json'), ['app.js']);
		});

		test('should not match partial matches inside other extensions', () => {
			deepStrictEqual(findJsFiles('file.jsmith'), []);
		});

		test('should match .js at end of command', () => {
			deepStrictEqual(findJsFiles('/path/to/script.js'), ['script.js']);
		});
	});
});


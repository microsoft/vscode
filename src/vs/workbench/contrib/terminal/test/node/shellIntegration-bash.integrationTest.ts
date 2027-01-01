/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, ok } from 'assert';
import { execFileSync } from 'child_process';
import { FileAccess } from '../../../../../base/common/network.js';
import { isLinux } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

(isLinux ? suite : suite.skip)('Terminal - Bash shell integration', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function assertCommandTracking(promptCommand: string) {
		const script = FileAccess.asFileUri('vs/workbench/contrib/terminal/common/scripts/shellIntegration-bash.sh').fsPath;
		const output = execFileSync('/bin/bash', ['--noprofile', '--init-file', script, '-i'], {
			env: {
				HOME: '/dev/null',
				HISTFILE: '/dev/null',
				HISTCONTROL: 'ignoredups',
				TERM: 'dumb',
				PROMPT_COMMAND: promptCommand,
			},
			encoding: 'utf8',
			input: 'echo alpha\nfalse\necho omega\n',
			stdio: 'pipe',
			timeout: 5000,
		});

		// The replacement prints a blank line before each prompt except the first.
		ok(output.includes('alpha\n\n'));
		deepStrictEqual(Array.from(output.matchAll(/\x1b\]633;([ECD][^\x07]*)\x07/g), match => match[1]), [
			'E;echo alpha;', 'C', 'D;0',
			'E;false;', 'C', 'D;1',
			'E;echo omega;', 'C', 'D;0',
		]);
	}

	test('tracks successive commands when the Kali prompt replaces itself', () => {
		assertCommandTracking('PROMPT_COMMAND=echo');
	});

	test('tracks commands once when the prompt moves the hook to a later array entry', function () {
		// Bash only executes all PROMPT_COMMAND array entries starting in 5.1.
		const [major, minor] = execFileSync('/bin/bash', ['-c', 'echo "$BASH_VERSION"'], { env: {}, encoding: 'utf8' }).split('.', 2).map(Number);
		if (major < 5 || (major === 5 && minor < 1)) {
			this.skip();
		}
		assertCommandTracking('PROMPT_COMMAND=(echo __vsc_prompt_cmd_original)');
	});
});

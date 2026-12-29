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

	test('tracks successive commands when the Kali prompt replaces itself', () => {
		const script = FileAccess.asFileUri('vs/workbench/contrib/terminal/common/scripts/shellIntegration-bash.sh').fsPath;
		const output = execFileSync('/bin/bash', ['--noprofile', '--init-file', script, '-i'], {
			env: {
				HOME: '/dev/null',
				HISTFILE: '/dev/null',
				HISTCONTROL: 'ignoredups',
				TERM: 'dumb',
				PROMPT_COMMAND: 'PROMPT_COMMAND=echo',
			},
			encoding: 'utf8',
			input: 'echo alpha\nfalse\necho omega\n',
			stdio: 'pipe',
			timeout: 5000,
		});

		// Kali prints a blank line before each prompt except the first.
		ok(output.includes('alpha\n\n'));
		deepStrictEqual(Array.from(output.matchAll(/\x1b\]633;([ECD][^\x07]*)\x07/g), match => match[1]), [
			'E;echo alpha;', 'C', 'D;0',
			'E;false;', 'C', 'D;1',
			'E;echo omega;', 'C', 'D;0',
		]);
	});
});

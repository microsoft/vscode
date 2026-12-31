/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { strictEqual } from 'assert';
import { OperatingSystem, OS } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { collapseTildePath, sanitizeCwd, escapeNonWindowsPath } from '../../common/terminalEnvironment.js';
import { PosixShellType, WindowsShellType, GeneralShellType } from '../../common/terminal.js';

suite('terminalEnvironment', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('collapseTildePath', () => {
		test('should return empty string for a falsy path', () => {
			strictEqual(collapseTildePath('', '/foo', OperatingSystem.Linux), '');
			strictEqual(collapseTildePath(undefined, '/foo', OperatingSystem.Linux), '');
		});
		test('should return path for a falsy user home', () => {
			strictEqual(collapseTildePath('/foo', '', OperatingSystem.Linux), '/foo');
			strictEqual(collapseTildePath('/foo', undefined, OperatingSystem.Linux), '/foo');
		});
		test('should not collapse when user home isn\'t present', () => {
			strictEqual(collapseTildePath('/foo', '/bar', OperatingSystem.Linux), '/foo');
			strictEqual(collapseTildePath('C:\\foo', 'C:\\bar', OperatingSystem.Windows), 'C:\\foo');
		});
		test('should collapse with Windows separators', () => {
			strictEqual(collapseTildePath('C:\\foo\\bar', 'C:\\foo', OperatingSystem.Windows), '~\\bar');
			strictEqual(collapseTildePath('C:\\foo\\bar', 'C:\\foo\\', OperatingSystem.Windows), '~\\bar');
			strictEqual(collapseTildePath('C:\\foo\\bar\\baz', 'C:\\foo\\', OperatingSystem.Windows), '~\\bar\\baz');
			strictEqual(collapseTildePath('C:\\foo\\bar\\baz', 'C:\\foo', OperatingSystem.Windows), '~\\bar\\baz');
		});
		test('should collapse mixed case with Windows separators', () => {
			strictEqual(collapseTildePath('c:\\foo\\bar', 'C:\\foo', OperatingSystem.Windows), '~\\bar');
			strictEqual(collapseTildePath('C:\\foo\\bar\\baz', 'c:\\foo', OperatingSystem.Windows), '~\\bar\\baz');
		});
		test('should collapse with Posix separators', () => {
			strictEqual(collapseTildePath('/foo/bar', '/foo', OperatingSystem.Linux), '~/bar');
			strictEqual(collapseTildePath('/foo/bar', '/foo/', OperatingSystem.Linux), '~/bar');
			strictEqual(collapseTildePath('/foo/bar/baz', '/foo', OperatingSystem.Linux), '~/bar/baz');
			strictEqual(collapseTildePath('/foo/bar/baz', '/foo/', OperatingSystem.Linux), '~/bar/baz');
		});
		test('should not collapse differently cased paths on Linux', () => {
			strictEqual(collapseTildePath('/home/alice', '/home/Alice', OperatingSystem.Linux), '/home/alice');
			strictEqual(collapseTildePath('/home/alice/project', '/home/Alice', OperatingSystem.Linux), '/home/alice/project');
		});
		test('should collapse differently cased paths on macOS', () => {
			strictEqual(collapseTildePath('/Users/alice', '/Users/Alice', OperatingSystem.Macintosh), '~');
			strictEqual(collapseTildePath('/Users/alice/project', '/Users/Alice', OperatingSystem.Macintosh), '~/project');
		});
		test('should collapse exact user home to ~', () => {
			strictEqual(collapseTildePath('/foo', '/foo', OperatingSystem.Linux), '~');
			strictEqual(collapseTildePath('/foo/', '/foo', OperatingSystem.Linux), '~');
			strictEqual(collapseTildePath('/foo', '/foo/', OperatingSystem.Linux), '~');
			strictEqual(collapseTildePath('C:\\foo', 'C:\\foo', OperatingSystem.Windows), '~');
			strictEqual(collapseTildePath('C:\\foo\\', 'C:\\foo', OperatingSystem.Windows), '~');
			strictEqual(collapseTildePath('c:\\foo', 'C:\\foo', OperatingSystem.Windows), '~');
		});
		test('should not collapse when user home is only a substring or prefix match', () => {
			strictEqual(collapseTildePath('/foo_bar', '/foo', OperatingSystem.Linux), '/foo_bar');
			strictEqual(collapseTildePath('/foo_bar/baz', '/foo', OperatingSystem.Linux), '/foo_bar/baz');
			strictEqual(collapseTildePath('/var/log/foo/bar', '/foo', OperatingSystem.Linux), '/var/log/foo/bar');
			strictEqual(collapseTildePath('C:\\foo_bar', 'C:\\foo', OperatingSystem.Windows), 'C:\\foo_bar');
			strictEqual(collapseTildePath('C:\\foo_bar\\baz', 'C:\\foo', OperatingSystem.Windows), 'C:\\foo_bar\\baz');
			strictEqual(collapseTildePath('D:\\backup\\foo\\bar', 'C:\\foo', OperatingSystem.Windows), 'D:\\backup\\foo\\bar');
		});
		test('should not collapse when user home is a root or drive root directory', () => {
			strictEqual(collapseTildePath('/foo/bar', '/', OperatingSystem.Linux), '/foo/bar');
			strictEqual(collapseTildePath('/', '/', OperatingSystem.Linux), '/');
			strictEqual(collapseTildePath('C:\\Windows', 'C:\\', OperatingSystem.Windows), 'C:\\Windows');
			strictEqual(collapseTildePath('C:\\Windows', 'C:', OperatingSystem.Windows), 'C:\\Windows');
			strictEqual(collapseTildePath('c:\\Windows', 'C:\\', OperatingSystem.Windows), 'c:\\Windows');
			strictEqual(collapseTildePath('C:\\', 'C:\\', OperatingSystem.Windows), 'C:\\');
		});
		test('should collapse Windows OSC 7 URI-style paths', () => {
			strictEqual(collapseTildePath('/C:/foo', 'C:\\foo', OperatingSystem.Windows), '~');
			strictEqual(collapseTildePath('/C:/foo/', 'C:\\foo', OperatingSystem.Windows), '~');
			strictEqual(collapseTildePath('/c:/foo', 'C:\\foo', OperatingSystem.Windows), '~');
			strictEqual(collapseTildePath('/C:/foo/bar', 'C:\\foo', OperatingSystem.Windows), '~\\bar');
			strictEqual(collapseTildePath('/C:/foo/bar', 'C:\\foo', OperatingSystem.Windows, '/'), '~/bar');
			strictEqual(collapseTildePath('/c:/FOO/bar', 'C:\\foo', OperatingSystem.Windows, '/'), '~/bar');
			strictEqual(collapseTildePath('/C:/foo/bar/baz', 'C:\\foo', OperatingSystem.Windows, '/'), '~/bar/baz');
			strictEqual(collapseTildePath('/C:/foo_bar', 'C:\\foo', OperatingSystem.Windows), '/C:/foo_bar');
		});
	});
	suite('sanitizeCwd', () => {
		if (OS === OperatingSystem.Windows) {
			test('should make the Windows drive letter uppercase', () => {
				strictEqual(sanitizeCwd('c:\\foo\\bar'), 'C:\\foo\\bar');
			});
		}
		test('should remove any wrapping quotes', () => {
			strictEqual(sanitizeCwd('\'/foo/bar\''), '/foo/bar');
			strictEqual(sanitizeCwd('"/foo/bar"'), '/foo/bar');
		});
	});

	suite('escapeNonWindowsPath', () => {
		test('should escape for bash/sh/zsh shells', () => {
			strictEqual(escapeNonWindowsPath('/foo/bar', PosixShellType.Bash), '\'/foo/bar\'');
			strictEqual(escapeNonWindowsPath('/foo/bar\'baz', PosixShellType.Bash), '\'/foo/bar\'\\\'\'baz\'');
			strictEqual(escapeNonWindowsPath('/foo/bar"baz', PosixShellType.Bash), '\'/foo/bar"baz\'');
			strictEqual(escapeNonWindowsPath('/foo/bar\'baz"qux', PosixShellType.Bash), '$\'/foo/bar\\\'baz"qux\'');
			strictEqual(escapeNonWindowsPath('/foo/bar', PosixShellType.Sh), '\'/foo/bar\'');
			strictEqual(escapeNonWindowsPath('/foo/bar\'baz', PosixShellType.Sh), '\'/foo/bar\'\\\'\'baz\'');
			strictEqual(escapeNonWindowsPath('/foo/bar', PosixShellType.Zsh), '\'/foo/bar\'');
			strictEqual(escapeNonWindowsPath('/foo/bar\'baz', PosixShellType.Zsh), '\'/foo/bar\'\\\'\'baz\'');
		});

		test('should escape for git bash', () => {
			strictEqual(escapeNonWindowsPath('/foo/bar', WindowsShellType.GitBash), '\'/foo/bar\'');
			strictEqual(escapeNonWindowsPath('/foo/bar\'baz', WindowsShellType.GitBash), '\'/foo/bar\'\\\'\'baz\'');
			strictEqual(escapeNonWindowsPath('/foo/bar"baz', WindowsShellType.GitBash), '\'/foo/bar"baz\'');
		});

		test('should escape for fish shell', () => {
			strictEqual(escapeNonWindowsPath('/foo/bar', PosixShellType.Fish), '\'/foo/bar\'');
			strictEqual(escapeNonWindowsPath('/foo/bar\'baz', PosixShellType.Fish), '\'/foo/bar\\\'baz\'');
			strictEqual(escapeNonWindowsPath('/foo/bar"baz', PosixShellType.Fish), '\'/foo/bar"baz\'');
			strictEqual(escapeNonWindowsPath('/foo/bar\'baz"qux', PosixShellType.Fish), '"/foo/bar\'baz\\"qux"');
		});

		test('should escape for PowerShell', () => {
			strictEqual(escapeNonWindowsPath('/foo/bar', GeneralShellType.PowerShell), '\'/foo/bar\'');
			strictEqual(escapeNonWindowsPath('/foo/bar\'baz', GeneralShellType.PowerShell), '\'/foo/bar\'\'baz\'');
			strictEqual(escapeNonWindowsPath('/foo/bar"baz', GeneralShellType.PowerShell), '\'/foo/bar"baz\'');
			strictEqual(escapeNonWindowsPath('/foo/bar\'baz"qux', GeneralShellType.PowerShell), '"/foo/bar\'baz`"qux"');
		});

		test('should default to POSIX escaping for unknown shells', () => {
			strictEqual(escapeNonWindowsPath('/foo/bar'), '\'/foo/bar\'');
			strictEqual(escapeNonWindowsPath('/foo/bar\'baz'), '\'/foo/bar\'\\\'\'baz\'');
		});

		test('should preserve special characters safely inside single quotes', () => {
			strictEqual(escapeNonWindowsPath('/foo/bar$(echo evil)', PosixShellType.Bash), '\'/foo/bar$(echo evil)\'');
			strictEqual(escapeNonWindowsPath('/foo/bar`whoami`', PosixShellType.Bash), '\'/foo/bar`whoami`\'');
			strictEqual(escapeNonWindowsPath('/foo/bar~baz', PosixShellType.Bash), '\'/foo/bar~baz\'');
			strictEqual(escapeNonWindowsPath('/foo/bar#comment', PosixShellType.Bash), '\'/foo/bar#comment\'');
			strictEqual(escapeNonWindowsPath('/foo/bar!cmd', PosixShellType.Bash), '\'/foo/bar!cmd\'');
			strictEqual(escapeNonWindowsPath('/foo/bar&bg', PosixShellType.Bash), '\'/foo/bar&bg\'');
			strictEqual(escapeNonWindowsPath('/foo/bar|pipe', PosixShellType.Bash), '\'/foo/bar|pipe\'');
			strictEqual(escapeNonWindowsPath('/foo/bar;next', PosixShellType.Bash), '\'/foo/bar;next\'');
			strictEqual(escapeNonWindowsPath('/foo/bar>out', PosixShellType.Bash), '\'/foo/bar>out\'');
			strictEqual(escapeNonWindowsPath('/foo/bar<in', PosixShellType.Bash), '\'/foo/bar<in\'');
			strictEqual(escapeNonWindowsPath('/foo/bar^caret', PosixShellType.Bash), '\'/foo/bar^caret\'');
			strictEqual(escapeNonWindowsPath('/foo/bar*glob', PosixShellType.Bash), '\'/foo/bar*glob\'');
		});

		test('should preserve special characters in paths with both quotes (bash)', () => {
			strictEqual(escapeNonWindowsPath('/foo/bar~baz\'"qux', PosixShellType.Bash), '$\'/foo/bar~baz\\\'\"qux\'');
		});

		test('should escape $ inside double quotes for fish bothQuotes path', () => {
			strictEqual(escapeNonWindowsPath('/foo/$bar\'"baz', PosixShellType.Fish), '"/foo/\\$bar\'\\\"baz"');
		});

		test('should escape $ and ` inside double quotes for PowerShell bothQuotes path', () => {
			strictEqual(escapeNonWindowsPath('/foo/$bar`cmd\'"baz', GeneralShellType.PowerShell), '"/foo/`$bar``cmd\'`"baz"');
		});
	});
});

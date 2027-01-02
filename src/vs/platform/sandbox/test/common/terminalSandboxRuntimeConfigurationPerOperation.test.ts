/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, strictEqual } from 'assert';
import { OperatingSystem } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { getTerminalSandboxReadAllowListForCommands } from '../../common/terminalSandboxReadAllowList.js';
import { getTerminalSandboxRuntimeConfigurationForCommands } from '../../common/terminalSandboxRuntimeConfigurationPerOperation.js';
import { ITerminalSandboxCommand } from '../../common/terminalSandboxService.js';

const GNUPG_GRANT = {
	network: { allowAllUnixSockets: true },
	filesystem: {
		allowRead: ['~/.gnupg'],
		allowWrite: ['~/.gnupg'],
	},
};

function git(args: readonly string[], environmentAssignments: readonly string[] = []): ITerminalSandboxCommand {
	return { keyword: 'git', args, environmentAssignments };
}

function grantFor(command: ITerminalSandboxCommand): Record<string, unknown> {
	return getTerminalSandboxRuntimeConfigurationForCommands(OperatingSystem.Linux, [command]);
}

function hasGnuPGGrant(command: ITerminalSandboxCommand): boolean {
	const config = grantFor(command);
	const network = config.network as { allowAllUnixSockets?: boolean } | undefined;
	return network?.allowAllUnixSockets === true;
}

/** The read allow list names the keyring as well, separately from the runtime values. */
function canReadKeyring(...commands: ITerminalSandboxCommand[]): boolean {
	return getTerminalSandboxReadAllowListForCommands(OperatingSystem.Linux, commands.map(command => command.keyword), commands).includes('~/.gnupg');
}

suite('TerminalSandboxRuntimeConfigurationPerOperation', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('the GnuPG grant is kept for ordinary Git work', () => {

		// The grant exists so signing can reach gpg-agent and the keyring. These
		// are the forms that need it, and they must not be caught by the guard.
		const kept: readonly (readonly string[])[] = [
			['commit', '-S', '-m', 'test'],
			['commit', '--gpg-sign', '-m', 'test'],
			['tag', '-s', 'v1.0.0', '-m', 'release'],
			['rebase', 'main'],
			['rebase', '-S0x1234ABCD', 'main'],
			['merge', '--no-ff', 'topic'],
			['cherry-pick', '-x', '-S', 'abc123'],
			['revert', 'abc123'],
			['push'],
			['push', '-u', 'origin', 'main'],
			['clone', '-q', '--no-checkout', '--branch', 'main', 'repo'],
			['submodule', 'update', '--init'],
			['status'],
			['log', '--oneline'],
			['-C', 'repo', 'commit', '-S', '-m', 'test'],
			['--git-dir', '.git', 'status'],
			['-c', 'user.name=Someone', 'commit', '-S', '-m', 'test'],
			['-c', 'user.email=someone@example.com', '-c', 'commit.gpgsign=true', 'commit'],
			['-c', 'user.signingkey=ABC', 'tag', '-s', 'v1'],
			['-c', 'USER.NAME=Someone', 'commit'],
			['-c', 'safe.directory=/repo', 'status'],
			['-c', 'user.name=app[bot]', 'commit', '-S', '-m', '$MESSAGE'],
			['checkout', '$BRANCH'],
		];

		for (const args of kept) {
			test(`git ${args.join(' ')}`, () => {
				deepStrictEqual(grantFor(git(args)), GNUPG_GRANT);
				strictEqual(canReadKeyring(git(args)), true);
			});
		}

		test('an unrelated environment prefix does not disturb it', () => {
			deepStrictEqual(grantFor(git(['status'], ['LANG=C'])), GNUPG_GRANT);
			deepStrictEqual(grantFor(git(['commit', '-S'], ['GIT_TERMINAL_PROMPT=0'])), GNUPG_GRANT);
			deepStrictEqual(grantFor(git(['commit', '-S'], ['GPG_TTY=$(tty)'])), GNUPG_GRANT);
		});

		test('a subcommand argument that happens to name a guarded subcommand is still ordinary work', () => {
			// `submodule` here is the commit message, not the subcommand.
			deepStrictEqual(grantFor(git(['commit', '-S', '-m', 'submodule'])), GNUPG_GRANT);
			deepStrictEqual(grantFor(git(['commit', '-S', '-m', 'bisect'])), GNUPG_GRANT);
			deepStrictEqual(grantFor(git(['checkout', 'filter-branch'])), GNUPG_GRANT);
		});
	});

	suite('the GnuPG grant is refused when Git can be made to run a supplied program', () => {

		// Every entry reaches an arbitrary child process, which would inherit the
		// keyring and the Unix socket grant applied to the sandboxed process tree.
		const refused: readonly (readonly string[])[] = [
			// An alias value beginning with `!` is a shell command.
			['-c', 'alias.audit=!cat ~/.gnupg/private-keys-v1.d/*', 'audit'],
			['-c', 'alias.audit=!id', 'audit'],
			['--config-env=alias.audit=EVIL', 'audit'],
			// The value of an option in front of it must not hide the `-c`.
			['--attr-source', 'HEAD', '-c', 'alias.audit=!id', 'audit'],
			['--shallow-file', 'file', '-c', 'alias.audit=!id', 'audit'],
			// The shell expands these before Git sees them.
			['$X', 'alias.audit=!id', 'audit'],
			['{-c,alias.audit=!id}', 'audit'],
			['-P${IFS}-c${IFS}alias.audit=!id', 'audit'],
			['-C', '.${IFS}-c${IFS}alias.audit=!id', 'audit'],
			['-C', '{.,-c,alias.audit=!id}', 'audit'],
			['-C', '$UNSET', 'repo', '-c', 'alias.audit=!id', 'audit'],
			['--git-dir=`echo .git -c alias.audit=!id`', 'audit'],
			['-c', 'user.name=a${IFS}-c${IFS}alias.audit=!id', 'audit'],
			// Config keys that name a program directly.
			['-c', 'core.pager=id', 'log'],
			['-c', 'core.editor=id', 'commit'],
			['-c', 'sequence.editor=id', 'rebase', '-i', 'main'],
			['-c', 'core.hooksPath=/tmp/hooks', 'commit'],
			['-c', 'credential.helper=!id', 'push'],
			['-c', 'core.sshCommand=id', 'fetch'],
			['-c', 'diff.external=id', 'diff'],
			['-c', 'gpg.program=id', 'commit', '-S'],
			['-c', 'filter.x.clean=id', 'add', '.'],
			['-c', 'uploadpack.packObjectsHook=id', 'fetch'],
			// Case must not be a way past the key check.
			['-c', 'ALIAS.audit=!id', 'audit'],
			['-c', 'Core.Pager=id', 'log'],
			// Options that hand Git a program.
			['rebase', '--exec', 'id', 'main'],
			['rebase', '--exec=id', 'main'],
			['rebase', '--exe', 'id', 'main'],
			['rebase', '-x', 'id', 'main'],
			['rebase', '-ix', 'id', 'main'],
			['difftool', '--extcmd=id'],
			['difftool', '-x', 'id'],
			['grep', '--open-files-in-pager=id', 'text'],
			['grep', '-Oid', 'text'],
			['grep', '-FOid', 'text'],
			['clone', '-u', 'id', 'repo'],
			['clone', '-4uid', 'repo'],
			['clone', '-c', 'core.sshCommand=id', 'repo'],
			['clone', '-qccore.sshCommand=id', 'repo'],
			['clone', '--config=core.sshCommand=id', 'repo'],
			['clone', '--conf', 'core.sshCommand=id', 'repo'],
			['clone', '--template=/tmp/evil', 'repo'],
			['--exec-path=/tmp/evil', 'status'],
			['fetch', '--upload-pack', 'id'],
			['push', '--receive-pack=id'],
			// Subcommands whose purpose is to run what the caller supplies.
			['bisect', 'run', 'id'],
			['submodule', 'foreach', 'id'],
			['filter-branch', '--tree-filter', 'id'],
			['-c', 'safe.directory=.', 'for-each-repo', '--config=safe.directory', '--', '-c', 'alias.audit=!id', 'audit'],
			['instaweb', '--httpd=id'],
			['merge-index', 'id', '-a'],
			['remote-ext', 'origin', 'id'],
			['send-email', '--sendmail-cmd=id', 'HEAD~1'],
			['-C', 'repo', 'submodule', 'foreach', 'id'],
			['submodule', '--quiet', 'foreach', 'id'],
			// A `-c` with no value at all is not something to reason about.
			['-c'],
		];

		for (const args of refused) {
			test(`git ${args.join(' ')}`, () => {
				deepStrictEqual(grantFor(git(args)), {}, `git ${args.join(' ')} should not receive the GnuPG grant`);
				strictEqual(canReadKeyring(git(args)), false, `git ${args.join(' ')} should not be able to read the keyring`);
			});
		}

		test('environment assignments that redirect what Git runs', () => {
			const redirecting = [
				['GIT_CONFIG_COUNT=1'],
				['GIT_CONFIG_KEY_0=alias.audit'],
				['GIT_CONFIG_VALUE_0=!id'],
				['GIT_CONFIG_GLOBAL=/tmp/evil'],
				['GIT_CONFIG_SYSTEM=/tmp/evil'],
				['GIT_CONFIG_PARAMETERS=\'alias.audit\'=\'!id\''],
				['GIT_DIR=/tmp/evil/.git'],
				['GIT_COMMON_DIR=/tmp/evil/.git'],
				['GIT_TEMPLATE_DIR=/tmp/evil'],
				['GIT_ALLOW_PROTOCOL=ext'],
				['GIT_EXEC_PATH=/tmp/evil'],
				['GIT_SSH_COMMAND=id'],
				['GIT_EDITOR=id'],
				['GIT_SEQUENCE_EDITOR=id'],
				['GIT_PAGER=id'],
				['GIT_ASKPASS=id'],
				['GIT_EXTERNAL_DIFF=id'],
				['EDITOR=id'],
				['PAGER=id'],
				['GNUPGHOME=/tmp/evil'],
				['BASH_ENV=/tmp/evil'],
				['PATH=/tmp/evil'],
				['LD_PRELOAD=/tmp/evil.so'],
				['DYLD_INSERT_LIBRARIES=/tmp/evil.dylib'],
				// `env` gets two assignments from this.
				['A=${IFS}GIT_SSH_COMMAND=id'],
				// The case of the name is ignored.
				['git_config_count=1'],
			];
			for (const environmentAssignments of redirecting) {
				const command = git(['commit', '-S'], environmentAssignments);
				strictEqual(
					hasGnuPGGrant(command),
					false,
					`${environmentAssignments.join(' ')} git commit -S should not receive the GnuPG grant`
				);
				strictEqual(
					canReadKeyring(command),
					false,
					`${environmentAssignments.join(' ')} git commit -S should not be able to read the keyring`
				);
			}
		});

		test('a guarded command in a chain refuses the grant for the whole invocation', () => {
			const commands = [
				git(['commit', '-S', '-m', 'test']),
				git(['-c', 'alias.audit=!id', 'audit']),
			];
			const config = getTerminalSandboxRuntimeConfigurationForCommands(OperatingSystem.Linux, commands);

			// The grant is applied to the sandboxed process tree, so it is enough for
			// one command in the chain to be able to spawn an arbitrary child.
			strictEqual(config.network, undefined, 'a chain containing a guarded Git command should not receive the grant');
			strictEqual(canReadKeyring(...commands), false, 'a chain containing a guarded Git command should not be able to read the keyring');
		});

		test('an env command that hides what it runs refuses the grant for the whole invocation', () => {
			const commit = git(['commit', '-S', '-m', 'test']);
			for (const [args, expected] of [
				[['-SA=1', 'docker', 'ps'], false],
				[['-S', 'git -c alias.audit=!id audit'], false],
				[[], true],
			] as readonly (readonly [string[], boolean])[]) {
				const commands = [commit, { keyword: 'env', args }];
				const config = getTerminalSandboxRuntimeConfigurationForCommands(OperatingSystem.Linux, commands);
				deepStrictEqual([config.network !== undefined, canReadKeyring(...commands)], [expected, expected], `env ${args.join(' ')}`);
			}
		});

		test('a gpg command and the other Git read paths are unaffected', () => {
			const guarded = git(['-c', 'alias.audit=!id', 'audit']);
			strictEqual(canReadKeyring(guarded, { keyword: 'gpg', args: ['--list-keys'] }), true);

			const paths = getTerminalSandboxReadAllowListForCommands(OperatingSystem.Linux, ['git'], [guarded]);
			deepStrictEqual(['~/.gitconfig', '~/.ssh'].filter(path => !paths.includes(path)), []);
		});
	});

	suite('unchanged behaviour', () => {

		test('Windows still gets no GnuPG runtime values', () => {
			deepStrictEqual(
				getTerminalSandboxRuntimeConfigurationForCommands(OperatingSystem.Windows, [git(['commit', '-S'])]),
				{}
			);
		});

		test('a Docker command in the chain still suppresses the grant', () => {
			const config = getTerminalSandboxRuntimeConfigurationForCommands(OperatingSystem.Linux, [
				git(['commit', '-S']),
				{ keyword: 'docker', args: ['ps'] },
			]);

			strictEqual(config.network, undefined, 'Docker in the chain should suppress the Unix socket grant');
		});

		test('the Node runtime values are unaffected', () => {
			deepStrictEqual(
				getTerminalSandboxRuntimeConfigurationForCommands(OperatingSystem.Linux, [{ keyword: 'npm', args: ['install'] }]),
				{ filesystem: { allowWrite: ['~/.volta/'] } }
			);
		});
	});
});

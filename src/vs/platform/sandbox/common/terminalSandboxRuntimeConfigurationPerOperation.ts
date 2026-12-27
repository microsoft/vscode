/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { OperatingSystem } from '../../../base/common/platform.js';
import type { ITerminalSandboxCommand } from './terminalSandboxService.js';
import { getCommandSubcommand, type ITerminalSandboxCommandRule, matchesTerminalSandboxCommandRule } from './terminalSandboxCommandRules.js';

export const enum TerminalSandboxRuntimeConfigurationOperation {
	GnuPG = 'gnupg',
	Node = 'node',
}

/**
 * `-c name=value` overrides that cannot make Git run a program.
 *
 * This is an allow list rather than a deny list on purpose. Git has many
 * configuration keys that name a program to execute -- `alias.*`, `core.pager`,
 * `core.editor`, `sequence.editor`, `core.sshCommand`, `core.hooksPath`,
 * `credential.helper`, `diff.external`, `*.textconv`, `filter.*.clean`,
 * `gpg.program`, `uploadpack.packObjectsHook` -- and more arrive with new Git
 * versions. Enumerating those would leave the grant one new key away from being
 * escapable, so only keys known to be inert are accepted.
 */
const gitConfigOverridesThatCannotRunAProgram = new Set([
	'user.name',
	'user.email',
	'user.signingkey',
	'commit.gpgsign',
	'tag.gpgsign',
	'push.gpgsign',
	'gpg.format',
	'core.autocrlf',
	'core.safecrlf',
	'core.filemode',
	'core.longpaths',
	'init.defaultbranch',
	'advice.detachedhead',
	'safe.directory',
]);

/** Git options that name a program outright, or the folder that Git runs its programs from. */
const gitOptionsThatNameAProgram = [
	'--exec',
	'--exec-path',
	'--extcmd',
	'--open-files-in-pager',
	'--receive-pack',
	'--upload-pack',
];

/**
 * Options that do so for one subcommand only, because other subcommands use the
 * same spelling for something else. Short options can be combined and can hold
 * their value, as in `-ix<command>`.
 */
const gitSubcommandOptionsThatNameAProgram = new Map([
	// `-c` and `--config` set any configuration key, and the hooks in the folder
	// given with `--template` run when the clone is checked out.
	['clone', /^(-[a-zA-Z0-9]*[cu]|--co|--te)/],
	['difftool', /^-[a-zA-Z0-9]*x/],
	['grep', /^-[a-zA-Z0-9]*O/],
	['rebase', /^-[a-z]*x/], // `-S` can hold a key id with an `x` in it
]);

/** Git subcommands that run a command the caller supplies. */
const gitSubcommandsThatRunSuppliedCommands = new Set([
	'bisect',        // `git bisect run <command>`
	'filter-branch', // `--tree-filter`, `--index-filter`, ...
	'for-each-repo', // `git for-each-repo --config=<key> -- <Git options>`
	'instaweb',      // `--httpd=<command>`
	'merge-index',   // `git merge-index <command>`
	'remote-ext',    // `git remote-ext <remote> <command>`
	'send-email',    // `--sendmail-cmd`, `--to-cmd`, ...
]);

/**
 * Git's own options that take a separate value, so a value is never mistaken
 * for the subcommand.
 */
const gitOptionsWithValue = new Set([
	'-c',
	'-C',
	'--attr-source',
	'--config-env',
	'--git-dir',
	'--work-tree',
	'--namespace',
	'--exec-path',
	'--shallow-file',
	'--super-prefix',
]);

/**
 * Environment variables that change what a Git invocation executes, either by
 * pointing Git at configuration the caller supplies or by naming a program
 * directly. The last group redirects any child process, not just Git's.
 */
const environmentVariablesThatCanRunAProgram = new Set([
	'GIT_CONFIG',
	'GIT_CONFIG_GLOBAL',
	'GIT_CONFIG_SYSTEM',
	'GIT_CONFIG_COUNT',
	'GIT_CONFIG_PARAMETERS',
	'GIT_DIR',
	'GIT_COMMON_DIR',
	'GIT_WORK_TREE',
	'GIT_TEMPLATE_DIR',
	'GIT_ALLOW_PROTOCOL',
	'GIT_EXEC_PATH',
	'GIT_SSH',
	'GIT_SSH_COMMAND',
	'GIT_ASKPASS',
	'GIT_EDITOR',
	'GIT_SEQUENCE_EDITOR',
	'GIT_PAGER',
	'GIT_EXTERNAL_DIFF',
	'GIT_PROXY_COMMAND',
	'EDITOR',
	'VISUAL',
	'PAGER',
	'SSH_ASKPASS',
	'GNUPGHOME', // `agent-program` in its `gpg.conf`
	'BASH_ENV',
	'PATH',
	'LD_AUDIT',
	'LD_PRELOAD',
	'LD_LIBRARY_PATH',
	'DYLD_INSERT_LIBRARIES',
	'DYLD_LIBRARY_PATH',
]);

const environmentVariablePrefixesThatCanRunAProgram = [
	'GIT_CONFIG_KEY_',
	'GIT_CONFIG_VALUE_',
];

/**
 * Whether this Git invocation can make Git run a program the command line
 * chooses.
 *
 * The GnuPG grant below exists so that a signing operation can reach the
 * gpg-agent socket and the keyring. Git reaches those through a child process,
 * and the grant is applied to the whole sandboxed process tree, so any child
 * Git spawns inherits it. Matching on the `git` keyword alone therefore hands
 * the keyring and every Unix socket to whatever the command line can persuade
 * Git to execute -- `git -c alias.audit='!cat ~/.gnupg/...' audit` reads as an
 * ordinary Git command to the rule and as an arbitrary shell command to Git.
 *
 * Ordinary signing needs none of these forms. A signing command that uses one
 * anyway, such as `GIT_EDITOR=true git commit -S`, loses the grant as well.
 */
function gitInvocationCanRunASuppliedProgram(command: ITerminalSandboxCommand): boolean {
	for (const assignment of command.environmentAssignments ?? []) {
		const name = assignment.substring(0, assignment.indexOf('=')).toUpperCase();
		if (environmentVariablesThatCanRunAProgram.has(name)) {
			return true;
		}
		if (environmentVariablePrefixesThatCanRunAProgram.some(prefix => name.startsWith(prefix))) {
			return true;
		}
		// `env A=${IFS}GIT_SSH_COMMAND=id` passes two assignments on.
		const expansionIndex = assignment.search(/[$`]/);
		if (expansionIndex !== -1 && assignment.includes('=', expansionIndex)) {
			return true;
		}
	}

	const subcommand = getCommandSubcommand(command.args, gitOptionsWithValue);
	if (subcommand !== undefined) {
		// Anything but a plain word is still to be expanded by the shell, as in `git $X`.
		if (!/^[\w-]+$/.test(subcommand)) {
			return true;
		}
		if (gitSubcommandsThatRunSuppliedCommands.has(subcommand)) {
			return true;
		}
		// The other `git submodule` commands do not take a command to run.
		if (subcommand === 'submodule' && command.args.includes('foreach')) {
			return true;
		}
	}

	// Most of these belong to the subcommand, so the whole argument list is scanned.
	const subcommandOption = subcommand === undefined ? undefined : gitSubcommandOptionsThatNameAProgram.get(subcommand);
	for (const arg of command.args) {
		// Git accepts any unambiguous prefix of a long option.
		const option = arg.includes('=') ? arg.substring(0, arg.indexOf('=')) : arg;
		if (option.length > 2 && gitOptionsThatNameAProgram.some(name => name.startsWith(option))) {
			return true;
		}
		if (subcommandOption?.test(arg)) {
			return true;
		}
	}

	// `-c` and `--config-env` are Git's own options, so only the tokens before
	// the subcommand count as configuration overrides. After the subcommand `-c`
	// belongs to it: `git commit -c <commit>` reuses a commit message, and
	// reading that as a configuration key would refuse the grant to an ordinary
	// signing command. `git clone -c` does set configuration and is covered above.
	//
	// A word that the shell has yet to expand can become none or several, which
	// moves or adds options: `-C .${IFS}-c${IFS}alias.audit=!id` holds a `-c`. The
	// quotes that would prevent it are gone by now, so `-C "$DIR"` is refused too.
	const canExpand = /[$`{*?[(]/;
	for (let i = 0; i < command.args.length; i++) {
		const arg = command.args[i];
		if (arg === '--' || !arg.startsWith('-')) {
			break;
		}
		if (canExpand.test(arg)) {
			return true;
		}

		const hasInlineValue = arg.includes('=');
		const option = hasInlineValue ? arg.substring(0, arg.indexOf('=')) : arg;
		if (option !== '-c' && option !== '--config-env') {
			if (!hasInlineValue && gitOptionsWithValue.has(option)) {
				i++;
				if (i < command.args.length && canExpand.test(command.args[i])) {
					return true;
				}
			}
			continue;
		}

		const override = hasInlineValue ? arg.substring(arg.indexOf('=') + 1) : command.args[++i];
		if (override === undefined) {
			return true;
		}
		const separatorIndex = override.indexOf('=');
		const key = (separatorIndex === -1 ? override : override.substring(0, separatorIndex)).toLowerCase();
		if (!gitConfigOverridesThatCannotRunAProgram.has(key)) {
			return true;
		}
		// Every word a brace or a wildcard makes of this starts with the key, so
		// only these can add an option. `user.name=app[bot]` is an ordinary value.
		if (/[$`]/.test(override)) {
			return true;
		}
	}

	return false;
}

/**
 * Whether any Git command in the invocation can make Git run a program the
 * command line chooses. A command is only reported as `env` when `env` runs
 * nothing or the parser cannot tell what it runs, as in `env -S 'git a'`, so one
 * with arguments counts as well.
 */
export function someGitCommandCanRunASuppliedProgram(commandDetails: readonly ITerminalSandboxCommand[]): boolean {
	return commandDetails.some(command => {
		const keyword = command.keyword.toLowerCase();
		return keyword === 'env' ? command.args.length > 0 : keyword === 'git' && gitInvocationCanRunASuppliedProgram(command);
	});
}

const terminalSandboxRuntimeConfigurationCommandRules: readonly ITerminalSandboxCommandRule<TerminalSandboxRuntimeConfigurationOperation>[] = [
	{
		keywords: ['node', 'npm', 'npx', 'pnpm', 'yarn', 'corepack', 'bun', 'deno', 'nvm', 'volta', 'fnm', 'asdf', 'mise'],
		value: TerminalSandboxRuntimeConfigurationOperation.Node,
	},
	{
		keywords: ['git'],
		value: TerminalSandboxRuntimeConfigurationOperation.GnuPG,
		condition: ({ os }) => os !== OperatingSystem.Windows,
	},
];

function getTerminalSandboxRuntimeConfigurationForOperation(operation: TerminalSandboxRuntimeConfigurationOperation, os: OperatingSystem): Record<string, unknown> {
	switch (operation) {
		case TerminalSandboxRuntimeConfigurationOperation.GnuPG:
			switch (os) {
				case OperatingSystem.Windows:
					return {};
				case OperatingSystem.Macintosh:
				case OperatingSystem.Linux:
				default:
					return {
						network: {
							allowAllUnixSockets: true
						},
						filesystem: {
							allowRead: [
								'~/.gnupg'
							],
							allowWrite: [
								'~/.gnupg'
							]
						}
					};
			}

		case TerminalSandboxRuntimeConfigurationOperation.Node:
			switch (os) {
				case OperatingSystem.Windows:
					return {};
				case OperatingSystem.Macintosh:
				case OperatingSystem.Linux:
				default:
					return {
						filesystem: {
							allowWrite: [
								'~/.volta/'
							]
						}
					};
			}
	}
}

export function getTerminalSandboxRuntimeConfigurationForCommands(os: OperatingSystem, commandDetails: readonly ITerminalSandboxCommand[]): Record<string, unknown> {
	const operations = new Set<TerminalSandboxRuntimeConfigurationOperation>();
	for (const command of commandDetails) {
		for (const rule of terminalSandboxRuntimeConfigurationCommandRules) {
			if (matchesTerminalSandboxCommandRule(command, rule, { os }) && shouldApplyRuntimeConfigurationOperation(rule.value, commandDetails)) {
				operations.add(rule.value);
			}
		}
	}

	const configuration: Record<string, unknown> = {};
	for (const operation of operations) {
		mergeAdditionalSandboxConfigProperties(configuration, getTerminalSandboxRuntimeConfigurationForOperation(operation, os));
	}
	return configuration;
}

function shouldApplyRuntimeConfigurationOperation(operation: TerminalSandboxRuntimeConfigurationOperation, commandDetails: readonly ITerminalSandboxCommand[]): boolean {
	switch (operation) {
		case TerminalSandboxRuntimeConfigurationOperation.GnuPG:
			// Docker socket access can grant host-level privileges, so do not allow all Unix
			// sockets when a Docker-related command is part of the sandbox invocation.
			//
			// The same reasoning covers a Git command that can run a supplied program: the
			// grant applies to the whole sandboxed process tree, so one such command
			// anywhere in the invocation is enough to pass the keyring and the sockets on
			// to an arbitrary child.
			return commandDetails.every(command => !command.keyword.toLowerCase().startsWith('docker'))
				&& !someGitCommandCanRunASuppliedProgram(commandDetails);
		case TerminalSandboxRuntimeConfigurationOperation.Node:
			return true;
	}
}

function mergeAdditionalSandboxConfigProperties(target: Record<string, unknown>, additional: Record<string, unknown>): void {
	for (const [key, value] of Object.entries(additional)) {
		if (!Object.prototype.hasOwnProperty.call(target, key)) {
			target[key] = value;
			continue;
		}

		const existingValue = target[key];
		if (Array.isArray(existingValue) && Array.isArray(value)) {
			target[key] = [...new Set([...existingValue, ...value])];
			continue;
		}
		if (isObjectForSandboxConfigMerge(existingValue) && isObjectForSandboxConfigMerge(value)) {
			mergeAdditionalSandboxConfigProperties(existingValue, value);
		}
	}
}

function isObjectForSandboxConfigMerge(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

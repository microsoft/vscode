/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Node, Parser, Query, QueryCapture, Tree } from '@vscode/tree-sitter-wasm';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { BugIndicatingError, ErrorNoTelemetry } from '../../../../../base/common/errors.js';
import { Lazy } from '../../../../../base/common/lazy.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { posix, win32 } from '../../../../../base/common/path.js';
import { ITreeSitterLibraryService } from '../../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import type { ITerminalSandboxCommand } from '../../../../../platform/sandbox/common/terminalSandboxService.js';
import { shouldRequireConfirmationForAutoApproveParse } from '../../../../../platform/terminal/common/autoApprove/autoApproveParseSafety.js';
import { SedFileWriteParser } from '../../../../../platform/terminal/common/autoApprove/sedFileWriteParser.js';
import { ICommandFileWriteParser } from './commandParsers/commandFileWriteParser.js';

export const enum TreeSitterCommandParserLanguage {
	Bash = 'bash',
	PowerShell = 'powershell',
}

export interface IAutoApprovalCommandParseResult {
	readonly subCommands: string[];
	readonly hasUnanalyzableSyntax: boolean;
}

/**
 * Matches a PowerShell command token of the form `-flag=` or `--flag=` at the
 * start of input or following whitespace. Used to work around a tree-sitter
 * PowerShell grammar limitation where POSIX-style `--flag=value` arguments
 * (e.g. `git log --format="a|b"`) are parsed as assignment expressions and
 * truncate the surrounding command.
 *
 * See https://github.com/microsoft/vscode/issues/294010
 * TODO: Remove once upstream tree-sitter PowerShell grammer is updated.
 */
const pwshFlagEqualsRegex = /(^|\s)(-{1,2}[\w-]+)=/g;

const envOptionsWithValue = new Set(['-u', '--unset', '-C', '--chdir', '-a', '--argv0']);

// TODO: Remove once upstream tree-sitter PowerShell grammer is updated.
function maskPwshFlagEquals(commandLine: string): string {
	return commandLine.replace(pwshFlagEqualsRegex, (_, pre, flag) => `${pre}${flag} `);
}

export class TreeSitterCommandParser extends Disposable {
	private readonly _parser: Lazy<Promise<Parser>>;
	private readonly _treeCache = this._register(new TreeCache());
	private readonly _commandFileWriteParsers: ICommandFileWriteParser[] = [
		new SedFileWriteParser(),
	];

	constructor(
		@ITreeSitterLibraryService private readonly _treeSitterLibraryService: ITreeSitterLibraryService,
	) {
		super();
		this._parser = new Lazy(() => this._treeSitterLibraryService.getParserClass().then(ParserCtor => new ParserCtor()));
	}

	async extractSubCommands(languageId: TreeSitterCommandParserLanguage, commandLine: string): Promise<string[]> {
		if (languageId === TreeSitterCommandParserLanguage.PowerShell) {
			const masked = maskPwshFlagEquals(commandLine);
			if (masked !== commandLine) {
				const captures = await this._queryTree(languageId, masked, '(command) @command');
				// Masked command line has identical character positions, so slice the original
				// to preserve the user-visible text (including the `=` characters).
				return captures.map(e => commandLine.substring(e.node.startIndex, e.node.endIndex));
			}
		}
		const captures = await this._queryTree(languageId, commandLine, '(command) @command');
		return captures.map(e => e.node.text);
	}

	async extractAutoApprovalSubCommands(languageId: TreeSitterCommandParserLanguage, commandLine: string): Promise<IAutoApprovalCommandParseResult> {
		const masked = languageId === TreeSitterCommandParserLanguage.PowerShell ? maskPwshFlagEquals(commandLine) : commandLine;
		const querySource = languageId === TreeSitterCommandParserLanguage.PowerShell
			? '(command) @command (assignment_expression) @unanalyzable (invokation_expression) @unanalyzable'
			: '(command) @command (variable_assignment) @unanalyzable (declaration_command) @unanalyzable';
		const { captures, hasError } = await this._queryTreeWithParseStatus(languageId, masked, querySource);
		const subCommands: string[] = [];
		let hasUnanalyzableSyntax = false;
		for (const capture of captures) {
			if (capture.name === 'command') {
				subCommands.push(masked === commandLine ? capture.node.text : commandLine.substring(capture.node.startIndex, capture.node.endIndex));
			} else if (capture.name === 'unanalyzable') {
				// Prefix env assignments (`FOO=bar git status`) are children of the
				// command node and are handled by the existing transient-env deny
				// path; only standalone shell-state mutations fail closed here.
				if (capture.node.type !== 'variable_assignment' || capture.node.parent?.type !== 'command') {
					hasUnanalyzableSyntax = true;
				}
			}
		}
		hasUnanalyzableSyntax ||= shouldRequireConfirmationForAutoApproveParse(
			languageId === TreeSitterCommandParserLanguage.PowerShell ? 'powershell' : 'bash',
			hasError,
		);
		return { subCommands, hasUnanalyzableSyntax };
	}

	async extractPwshDoubleAmpersandChainOperators(commandLine: string): Promise<QueryCapture[]> {
		const captures = await this._queryTree(TreeSitterCommandParserLanguage.PowerShell, commandLine, [
			'(',
			'  (pipeline',
			'    (pipeline_chain_tail) @double.ampersand)',
			')',
		].join('\n'));
		return captures;
	}

	/**
	 * Extracts executable command invocations from the command line and returns
	 * normalized command details for sandbox allow-listing.
	 *
	 * Example: `PATH=/bin /usr/bin/git commit -S -m "test" && npm install`
	 * returns:
	 * `[
	 * 	{ keyword: 'git', args: ['commit', '-S', '-m', 'test'], environmentAssignments: ['PATH=/bin'] },
	 * 	{ keyword: 'npm', args: ['install'] }
	 * ]`.
	 */
	async extractCommands(languageId: TreeSitterCommandParserLanguage, commandLine: string): Promise<ITerminalSandboxCommand[]> {
		const commandTexts = languageId === TreeSitterCommandParserLanguage.Bash
			? (await this._queryTree(languageId, commandLine, '(command) @command')).map(e => this._getBashCommandText(e.node))
			: await this.extractSubCommands(languageId, commandLine);
		const commands: ITerminalSandboxCommand[] = [];
		for (const commandText of commandTexts) {
			const command = this._parseCommand(commandText);
			if (command) {
				commands.push(command);
			}
		}
		return commands;
	}

	async getFileWrites(languageId: TreeSitterCommandParserLanguage, commandLine: string): Promise<string[]> {
		let query: string;
		switch (languageId) {
			case TreeSitterCommandParserLanguage.Bash:
				query = [
					'(file_redirect',
					'  destination: [(word) (string (string_content)) (raw_string) (concatenation)] @file)',
				].join('\n');
				break;
			case TreeSitterCommandParserLanguage.PowerShell:
				query = [
					'(redirection',
					'  (redirected_file_name) @file)',
				].join('\n');
				break;
		}
		const captures = await this._queryTree(languageId, commandLine, query);
		return captures.map(e => e.node.text.trim());
	}

	/**
	 * Extracts file targets from commands that perform file writes beyond shell redirections.
	 * Uses registered command parsers (e.g., for `sed -i`) to detect command-specific file writes.
	 * Returns an array of file paths that would be modified.
	 */
	async getCommandFileWrites(languageId: TreeSitterCommandParserLanguage, commandLine: string): Promise<string[]> {
		// Currently only bash-like shells are supported for command-specific parsing
		if (languageId !== TreeSitterCommandParserLanguage.Bash) {
			return [];
		}

		// Query for all commands
		const query = '(command) @command';
		const captures = await this._queryTree(languageId, commandLine, query);

		const result: string[] = [];
		for (const capture of captures) {
			const commandText = capture.node.text;
			for (const parser of this._commandFileWriteParsers) {
				if (parser.canHandle(commandText)) {
					result.push(...parser.extractFileWrites(commandText));
				}
			}
		}
		return result;
	}

	private async _queryTree(languageId: TreeSitterCommandParserLanguage, commandLine: string, querySource: string): Promise<QueryCapture[]> {
		const { tree, query } = await this._doQuery(languageId, commandLine, querySource);
		try {
			return query.captures(tree.rootNode);
		} finally {
			query.delete();
		}
	}

	private async _queryTreeWithParseStatus(languageId: TreeSitterCommandParserLanguage, commandLine: string, querySource: string): Promise<{ captures: QueryCapture[]; hasError: boolean }> {
		const { tree, query } = await this._doQuery(languageId, commandLine, querySource);
		try {
			return {
				captures: query.captures(tree.rootNode),
				hasError: tree.rootNode.hasError,
			};
		} finally {
			query.delete();
		}
	}

	/**
	 * Converts a command token to the stable keyword used by sandbox allow-list
	 * rules by stripping quotes, path segments, and common executable suffixes.
	 */
	private _normalizeCommandKeyword(token: string): string | undefined {
		const unquoted = token.replace(/^['"]|['"]$/g, '');
		if (!unquoted) {
			return undefined;
		}

		const pathBase = unquoted.includes('\\') ? win32.basename(unquoted) : posix.basename(unquoted);
		const normalized = pathBase.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/i, '');
		return normalized || undefined;
	}

	/**
	 * Returns the text of a command and the words after its redirections. The
	 * grammar makes those part of the redirection: in `git >log status` the
	 * command is `git`, and `status` is a second destination.
	 */
	private _getBashCommandText(command: Node): string {
		// A redirection after a list or a pipeline belongs to its last command.
		let body = command;
		while (body.parent && ['list', 'pipeline', 'negated_command'].includes(body.parent.type) && body.parent.lastNamedChild?.id === body.id) {
			body = body.parent;
		}
		if (body.parent?.type !== 'redirected_statement') {
			return command.text;
		}
		return [command.text, ...this._getWordsAfterRedirects(body.parent)].join(' ');
	}

	private _getWordsAfterRedirects(node: Node): string[] {
		const words: string[] = [];
		for (const redirect of node.childrenForFieldName('redirect')) {
			if (redirect?.type === 'heredoc_redirect') {
				words.push(...redirect.childrenForFieldName('argument').map(e => e?.text ?? ''), ...this._getWordsAfterRedirects(redirect));
			} else if (redirect) {
				// `>&-` closes the descriptor and has no destination.
				words.push(...redirect.childrenForFieldName('destination').slice(redirect.text.includes('&-') ? 0 : 1).map(e => e?.text ?? ''));
			}
		}
		return words;
	}

	/**
	 * Parses a single tree-sitter command node into command details, ignoring
	 * leading environment variable assignments such as `NODE_ENV=test npm run build`.
	 */
	private _parseCommand(commandText: string): ITerminalSandboxCommand | undefined {
		const tokens = this._splitCommandTokens(commandText);
		const environmentAssignments: string[] = [];
		let commandIndex = 0;
		while (commandIndex < tokens.length && this._isVariableAssignment(tokens[commandIndex])) {
			environmentAssignments.push(tokens[commandIndex]);
			commandIndex++;
		}

		let keyword = this._normalizeCommandKeyword(tokens[commandIndex] ?? '');
		if (!keyword) {
			return undefined;
		}
		if (keyword === 'env') {
			const wrappedCommandIndex = this._getEnvWrappedCommandIndex(tokens, commandIndex + 1);
			if (wrappedCommandIndex !== undefined) {
				for (const token of tokens.slice(commandIndex + 1, wrappedCommandIndex)) {
					if (this._isVariableAssignment(token)) {
						environmentAssignments.push(token);
					}
				}
				commandIndex = wrappedCommandIndex;
				keyword = this._normalizeCommandKeyword(tokens[commandIndex] ?? '');
				if (!keyword) {
					return undefined;
				}
			}
		}

		return {
			keyword,
			args: tokens.slice(commandIndex + 1),
			// Left off entirely when the command has no prefix assignments, so the
			// common case keeps the shape it had.
			...(environmentAssignments.length > 0 ? { environmentAssignments } : undefined),
		};
	}

	private _getEnvWrappedCommandIndex(tokens: readonly string[], startIndex: number): number | undefined {
		for (let i = startIndex; i < tokens.length; i++) {
			const token = tokens[i];
			if (this._isVariableAssignment(token)) {
				continue;
			}
			if (token === '--') {
				return i + 1 < tokens.length ? i + 1 : undefined;
			}
			if (token === '-' || token.startsWith('-')) {
				// The value of `-S` holds more arguments, which can include assignments.
				if (/^(-[i0v]*S|--s)/.test(token)) {
					return undefined;
				}
				const option = token.includes('=') ? token.substring(0, token.indexOf('=')) : token;
				if (!token.includes('=') && envOptionsWithValue.has(option)) {
					i++;
				}
				continue;
			}
			return i;
		}
		return undefined;
	}

	/**
	 * Splits enough shell syntax for sandbox allow-listing: whitespace separates
	 * tokens, quotes are removed, and backslash escapes preserve the escaped char
	 * unless it is a line break. A pair of quotes with nothing in it is a token.
	 */
	private _splitCommandTokens(commandText: string): string[] {
		const tokens: string[] = [];
		let current = '';
		let quote: '\'' | '"' | undefined;
		let hasQuotes = false;
		let escaping = false;

		for (const char of commandText.trim()) {
			if (escaping) {
				// The shell drops an escaped line break, which continues the line.
				if (char !== '\n') {
					current += char;
				}
				escaping = false;
				continue;
			}

			if (char === '\\' && quote !== '\'') {
				escaping = true;
				continue;
			}

			if (quote) {
				if (char === quote) {
					quote = undefined;
				} else {
					current += char;
				}
				continue;
			}

			if (char === '\'' || char === '"') {
				quote = char;
				hasQuotes = true;
				continue;
			}

			if (/\s/.test(char)) {
				if (current || hasQuotes) {
					tokens.push(current);
					current = '';
					hasQuotes = false;
				}
				continue;
			}

			current += char;
		}

		if (escaping) {
			current += '\\';
		}

		if (current || hasQuotes) {
			tokens.push(current);
		}

		return tokens;
	}

	/**
	 * Returns true for simple shell-style environment variable assignments that
	 * can prefix a command invocation.
	 */
	private _isVariableAssignment(token: string): boolean {
		return /^[A-Za-z_][A-Za-z0-9_]*=.*/.test(token);
	}

	private async _doQuery(languageId: TreeSitterCommandParserLanguage, commandLine: string, querySource: string): Promise<{ tree: Tree; query: Query }> {
		const language = await this._treeSitterLibraryService.getLanguagePromise(languageId);
		if (!language) {
			throw new BugIndicatingError('Failed to fetch language grammar');
		}

		let tree = this._treeCache.get(languageId, commandLine);
		if (!tree) {
			const parser = await this._parser.value;
			parser.setLanguage(language);
			const parsedTree = parser.parse(commandLine);
			if (!parsedTree) {
				throw new ErrorNoTelemetry('Failed to parse tree');
			}

			tree = parsedTree;
			this._treeCache.set(languageId, commandLine, tree);
		}

		const query = await this._treeSitterLibraryService.createQuery(language, querySource);
		if (!query) {
			throw new BugIndicatingError('Failed to create tree sitter query');
		}

		return { tree, query };
	}
}

/**
 * Caches trees temporarily to avoid reparsing the same command line multiple
 * times in quick succession.
 */
class TreeCache extends Disposable {
	private readonly _cache = new Map<string, Tree>();
	private readonly _clearScheduler = this._register(new MutableDisposable<RunOnceScheduler>());

	constructor() {
		super();
		this._register(toDisposable(() => this._cache.clear()));
	}

	get(languageId: TreeSitterCommandParserLanguage, commandLine: string): Tree | undefined {
		this._resetClearTimer();
		return this._cache.get(this._getCacheKey(languageId, commandLine));
	}

	set(languageId: TreeSitterCommandParserLanguage, commandLine: string, tree: Tree): void {
		this._resetClearTimer();
		this._cache.set(this._getCacheKey(languageId, commandLine), tree);
	}

	private _getCacheKey(languageId: TreeSitterCommandParserLanguage, commandLine: string): string {
		return `${languageId}:${commandLine}`;
	}

	private _resetClearTimer(): void {
		this._clearScheduler.value = new RunOnceScheduler(() => {
			this._cache.clear();
		}, 10000);
		this._clearScheduler.value.schedule();
	}
}

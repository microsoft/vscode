/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { Schemas } from '../../../base/common/network.js';
import { dirname, isEqual, joinPath } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../files/common/files.js';
import { ILocalGitRemote, ILocalGitService, NullLocalGitService } from './localGitService.js';

const MAX_PARENT_LOOKUPS = 50;

/**
 * Located Git repository root, its effective config file URI, and its HEAD file URI.
 */
export interface IGitConfigLocation {
	readonly rootUri: URI;
	readonly configUri: URI;
	readonly headUri?: URI;
}

/**
 * Resolved Git repository root, its configured fetch remotes, and optional tracking remote of HEAD.
 */
export interface IResolvedGitRepositoryRemotes {
	readonly rootUri: URI;
	readonly configUri?: URI;
	readonly upstreamRemote?: string;
	readonly remotes: readonly ILocalGitRemote[];
}

/**
 * Walks up parent directories from `workspaceUri` to locate a Git repository's config file.
 */
export async function findGitConfig(fileService: IFileService, workspaceUri: URI, token?: CancellationToken): Promise<IGitConfigLocation | undefined> {
	let current = workspaceUri;
	for (let i = 0; i < MAX_PARENT_LOOKUPS; i++) {
		if (token?.isCancellationRequested) {
			return undefined;
		}

		const dotGit = joinPath(current, '.git');
		const stat = await statIfExists(fileService, dotGit);
		if (token?.isCancellationRequested) {
			return undefined;
		}
		if (stat) {
			if (stat.isDirectory) {
				return { rootUri: current, configUri: joinPath(dotGit, 'config'), headUri: joinPath(dotGit, 'HEAD') };
			}
			const dotGitContent = await readFileIfExists(fileService, dotGit);
			if (token?.isCancellationRequested) {
				return undefined;
			}
			const gitDirPath = dotGitContent ? /^\s*gitdir:\s*(?<gitdir>.+?)\s*$/im.exec(dotGitContent)?.groups?.gitdir : undefined;
			if (gitDirPath) {
				const gitDir = resolveGitPath(current, gitDirPath);
				const commonDirPath = await readFileIfExists(fileService, joinPath(gitDir, 'commondir'));
				if (token?.isCancellationRequested) {
					return undefined;
				}
				const trimmedCommonDir = commonDirPath?.trim();
				const configRoot = trimmedCommonDir ? resolveGitPath(gitDir, trimmedCommonDir) : gitDir;
				return { rootUri: current, configUri: joinPath(configRoot, 'config'), headUri: joinPath(gitDir, 'HEAD') };
			}
		}

		const parent = dirname(current);
		if (isEqual(parent, current)) {
			break;
		}
		current = parent;
	}
	return undefined;
}

/**
 * Parses `[remote "<name>"]` fetch URLs from a Git config file, preserving order and keeping the first URL per remote.
 */
export function parseGitConfigRemotes(content: string): readonly ILocalGitRemote[] {
	const remotes: ILocalGitRemote[] = [];
	const seen = new Set<string>();
	let sectionRemote: string | undefined;

	for (const line of splitGitConfigLogicalLines(content)) {
		const section = /^\s*\[\s*remote\s*"(?<name>(?:\\.|[^"\\])+)"\s*\]\s*$/i.exec(line);
		if (section?.groups?.name) {
			sectionRemote = section.groups.name.replace(/\\(?<escaped>.)/g, '$<escaped>');
			continue;
		}
		if (/^\s*\[/.test(line)) {
			sectionRemote = undefined;
			continue;
		}
		const rawUrl = sectionRemote ? /^\s*url\s*=\s*(?<url>.+?)\s*$/i.exec(line)?.groups?.url : undefined;
		if (rawUrl && sectionRemote && !seen.has(sectionRemote)) {
			const fetchUrl = parseGitConfigValue(rawUrl);
			if (fetchUrl) {
				seen.add(sectionRemote);
				remotes.push({ name: sectionRemote, fetchUrl });
			}
		}
	}

	return remotes;
}

export interface IResolveGitRepositoryRemotesOptions {
	/** Whether to also resolve the current branch's upstream tracking remote name. Defaults to `true`. */
	readonly includeUpstreamRemote?: boolean;
}

/**
 * Resolves the Git repository root and fetch remotes for `folderUri`, preferring `ILocalGitService` for local files and falling back to `.git/config` for non-file URIs or when local Git is unavailable (`NullLocalGitService`).
 */
export async function resolveGitRepositoryRemotes(
	folderUri: URI,
	localGitService: ILocalGitService,
	fileService: IFileService,
	token?: CancellationToken,
	options?: IResolveGitRepositoryRemotesOptions,
): Promise<IResolvedGitRepositoryRemotes | undefined> {
	if (token?.isCancellationRequested) {
		return undefined;
	}

	const includeUpstreamRemote = options?.includeUpstreamRemote ?? true;

	if (folderUri.scheme === Schemas.file && !(localGitService instanceof NullLocalGitService)) {
		const operationId = generateUuid();
		const cancellationListener = token?.onCancellationRequested(() => {
			cancellationListener?.dispose();
			void localGitService.cancel(operationId).catch(() => { });
		});
		try {
			const root = await localGitService.getRepositoryRoot(operationId, folderUri.fsPath);
			if (token?.isCancellationRequested || !root) {
				return undefined;
			}
			const remotes = await localGitService.getFetchRemotes(operationId, root);
			if (token?.isCancellationRequested) {
				return undefined;
			}
			const upstreamRemote = includeUpstreamRemote && remotes.length > 0 && localGitService.getUpstreamRemote
				? await localGitService.getUpstreamRemote(operationId, root)
				: undefined;
			if (token?.isCancellationRequested) {
				return undefined;
			}
			return { rootUri: URI.file(root), upstreamRemote, remotes };
		} finally {
			cancellationListener?.dispose();
		}
	}

	if (token?.isCancellationRequested || !fileService.hasProvider(folderUri)) {
		return undefined;
	}

	const configLocation = await findGitConfig(fileService, folderUri, token);
	if (!configLocation || token?.isCancellationRequested) {
		return undefined;
	}

	const content = await readFileIfExists(fileService, configLocation.configUri);
	if (token?.isCancellationRequested) {
		return undefined;
	}

	const remotes = content !== undefined ? parseGitConfigRemotes(content) : [];
	let upstreamRemote: string | undefined;
	if (includeUpstreamRemote && content !== undefined && remotes.length > 0 && configLocation.headUri) {
		const headContent = await readFileIfExists(fileService, configLocation.headUri);
		if (token?.isCancellationRequested) {
			return undefined;
		}
		const branchName = headContent ? parseGitHeadBranchName(headContent) : undefined;
		if (branchName) {
			upstreamRemote = parseGitConfigBranchRemote(content, branchName);
		}
	}

	return {
		rootUri: configLocation.rootUri,
		configUri: configLocation.configUri,
		upstreamRemote,
		remotes,
	};
}

function parseGitHeadBranchName(headContent: string): string | undefined {
	const firstLine = headContent.split(/\r?\n/, 1)[0];
	return /^\s*ref:\s*refs\/heads\/(?<branch>.+?)\s*$/i.exec(firstLine)?.groups?.branch;
}

function parseGitConfigBranchRemote(content: string, branchName: string): string | undefined {
	let inTargetBranch = false;
	let remote: string | undefined;
	let merge: string | undefined;

	for (const line of splitGitConfigLogicalLines(content)) {
		const section = /^\s*\[\s*branch\s*"(?<name>(?:\\.|[^"\\])+)"\s*\]\s*$/i.exec(line);
		if (section?.groups?.name) {
			const unescaped = section.groups.name.replace(/\\(?<escaped>.)/g, '$<escaped>');
			inTargetBranch = unescaped === branchName;
			continue;
		}
		if (/^\s*\[/.test(line)) {
			inTargetBranch = false;
			continue;
		}
		if (!inTargetBranch) {
			continue;
		}
		const remoteMatch = /^\s*remote\s*=\s*(?<value>.+?)\s*$/i.exec(line);
		if (remoteMatch?.groups?.value) {
			remote = parseGitConfigValue(remoteMatch.groups.value);
			continue;
		}
		const mergeMatch = /^\s*merge\s*=\s*(?<value>.+?)\s*$/i.exec(line);
		if (mergeMatch?.groups?.value) {
			merge = parseGitConfigValue(mergeMatch.groups.value);
		}
	}

	return remote && remote !== '.' && merge ? remote : undefined;
}

/**
 * Splits a Git config file into logical lines, joining unescaped backslash-newline
 * continuations and stripping unquoted `#` / `;` comments.
 */
function splitGitConfigLogicalLines(content: string): string[] {
	const lines: string[] = [];
	let current = '';
	let quoted = false;
	let inComment = false;

	for (let index = 0; index < content.length; index++) {
		const char = content[index];
		if (inComment) {
			if (char === '\r' || char === '\n') {
				if (char === '\r' && content[index + 1] === '\n') {
					index++;
				}
				lines.push(current);
				current = '';
				quoted = false;
				inComment = false;
			}
			continue;
		}

		if (char === '\\') {
			const next = content[index + 1];
			if (next === '\n') {
				index++;
				continue;
			}
			if (next === '\r' && content[index + 2] === '\n') {
				index += 2;
				continue;
			}
			if (next !== undefined) {
				current += char + next;
				index++;
			} else {
				current += char;
			}
			continue;
		}

		if (char === '"') {
			quoted = !quoted;
			current += char;
			continue;
		}

		if (!quoted && (char === '#' || char === ';')) {
			inComment = true;
			continue;
		}

		if (char === '\r' || char === '\n') {
			if (char === '\r' && content[index + 1] === '\n') {
				index++;
			}
			lines.push(current);
			current = '';
			quoted = false;
			continue;
		}

		current += char;
	}

	if (current.length > 0) {
		lines.push(current);
	}

	return lines;
}

function resolveGitPath(base: URI, value: string): URI {
	const path = value.trim();
	if (/^[a-zA-Z]:[\\/]/.test(path)) {
		return base.scheme === Schemas.file ? URI.file(path) : base.with({ path: `/${path.replace(/\\/g, '/')}` });
	}
	const normalizedPath = path.replace(/\\/g, '/');
	if (normalizedPath.startsWith('/')) {
		return base.scheme === Schemas.file ? URI.file(path) : base.with({ path: normalizedPath });
	}
	return joinPath(base, normalizedPath);
}

async function statIfExists(fileService: IFileService, resource: URI) {
	try {
		return await fileService.stat(resource);
	} catch (error) {
		if (toFileOperationResult(error as Error) === FileOperationResult.FILE_NOT_FOUND) {
			return undefined;
		}
		throw error;
	}
}

async function readFileIfExists(fileService: IFileService, resource: URI): Promise<string | undefined> {
	try {
		return (await fileService.readFile(resource)).value.toString();
	} catch (error) {
		if (toFileOperationResult(error as Error) === FileOperationResult.FILE_NOT_FOUND) {
			return undefined;
		}
		throw error;
	}
}

function parseGitConfigValue(raw: string): string {
	let value = '';
	let quoted = false;
	for (let index = 0; index < raw.length; index++) {
		const char = raw[index];
		if (char === '"') {
			quoted = !quoted;
		} else if (!quoted && (char === '#' || char === ';')) {
			break;
		} else if (char === '\\' && index + 1 < raw.length) {
			value += raw[++index];
		} else {
			value += char;
		}
	}
	return value.trim();
}

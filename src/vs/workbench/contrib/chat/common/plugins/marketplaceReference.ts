/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { isValidBasename } from '../../../../../base/common/extpath.js';
import { ExtraKnownMarketplacesConfigDict, IExtraKnownMarketplaceConfigValue } from '../../../../../base/common/managedSettings.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isWeb, isWindows } from '../../../../../base/common/platform.js';
import { extUri, extUriIgnorePathCase, joinPath, normalizePath, removeTrailingPathSeparator } from '../../../../../base/common/resources.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ChatConfiguration } from '../constants.js';

export { extraKnownMarketplacesToConfigDict } from '../../../../../base/common/managedSettings.js';

export const DEFAULT_PLUGIN_MARKETPLACE = 'github/awesome-copilot#marketplace';

export const enum MarketplaceReferenceKind {
	GitHubShorthand = 'githubShorthand',
	GitUri = 'gitUri',
	LocalFileUri = 'localFileUri',
}

export interface IMarketplaceReference {
	readonly rawValue: string;
	readonly displayLabel: string;
	readonly cloneUrl: string;
	readonly canonicalId: string;
	readonly cacheSegments: readonly string[];
	readonly kind: MarketplaceReferenceKind;
	readonly ref?: string;
	readonly githubRepo?: string;
	readonly localRepositoryUri?: URI;
	readonly autoUpdate?: boolean;
}

/**
 * The two configuration layers behind plugin marketplaces:
 * - `userValues` — what's stored at {@link ChatConfiguration.PluginMarketplaces}
 *   (default + user). Writable by the user.
 * - `extraValues` — what's delivered via the `ChatExtraMarketplaces` enterprise
 *   policy into {@link ChatConfiguration.ExtraMarketplaces}. Read-only.
 *
 * Entries may be strings (`<owner>/<repo>` or git URIs) or, in the policy case,
 * {@link IExtraMarketplaceObjectEntry} objects — both shapes flow through
 * {@link parseMarketplaceReferences}.
 */
export interface IConfiguredMarketplaces {
	readonly userValues: readonly unknown[];
	readonly extraValues: readonly unknown[];
	readonly effectiveValues: readonly unknown[];
}

/** Shorthand-or-URI regex used to detect GitHub `owner/repo[#ref]` entries. */
const _githubShorthandRe = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:#.+)?$/;

export function readConfiguredMarketplaces(configurationService: IConfigurationService): IConfiguredMarketplaces {
	const userValues = configurationService.getValue<(string | object)[]>(ChatConfiguration.PluginMarketplaces) ?? [];

	// `ChatExtraMarketplaces` is stored as `{ [name]: url-or-shorthand }` when delivered by
	// policy. Convert each entry to the nested IExtraMarketplaceObjectEntry shape so that
	// parseMarketplaceReferences can set displayLabel = name (critical for enabledPlugins keys).
	const extraObj = configurationService.getValue<ExtraKnownMarketplacesConfigDict>(ChatConfiguration.ExtraMarketplaces) ?? {};
	const extraValues: IExtraMarketplaceObjectEntry[] = Object.entries(extraObj).flatMap(([name, value]) => {
		if (typeof value !== 'string') {
			return [];
		}
		const encoded = parseExtraMarketplaceConfigValue(value);
		const src = encoded?.source ?? value;
		const autoUpdate = encoded?.autoUpdate;
		const isGithubShorthand = _githubShorthandRe.test(src);
		return [isGithubShorthand
			? { name, autoUpdate, source: { source: 'github' as const, repo: src } }
			: { name, autoUpdate, source: { source: 'git' as const, url: src } }];
	});

	return {
		userValues,
		extraValues,
		effectiveValues: [...userValues, ...extraValues],
	};
}

function parseExtraMarketplaceConfigValue(value: string): IExtraKnownMarketplaceConfigValue | undefined {
	try {
		const parsed = JSON.parse(value);
		return parsed
			&& typeof parsed === 'object'
			&& typeof parsed.source === 'string'
			&& typeof parsed.autoUpdate === 'boolean'
			? parsed
			: undefined;
	} catch {
		return undefined;
	}
}

export function parseMarketplaceReferences(values: readonly unknown[]): IMarketplaceReference[] {
	const byCanonicalId = new Map<string, IMarketplaceReference>();

	for (const value of values) {
		let parsed: IMarketplaceReference | undefined;
		if (typeof value === 'string') {
			parsed = parseMarketplaceReference(value);
		} else if (value && typeof value === 'object') {
			parsed = parseMarketplaceObjectEntry(value as IExtraMarketplaceObjectEntry);
		}
		if (parsed) {
			const existing = byCanonicalId.get(parsed.canonicalId);
			if (!existing) {
				byCanonicalId.set(parsed.canonicalId, parsed);
			} else if (parsed.autoUpdate !== undefined) {
				byCanonicalId.set(parsed.canonicalId, { ...existing, autoUpdate: parsed.autoUpdate });
			}
		}
	}

	return [...byCanonicalId.values()];
}

/**
 * Object-form marketplace entry shape, as delivered via the enterprise
 * `managed_settings` policy or `.github/copilot/settings.json` workspace
 * file. `name` (when present) is used as the marketplace's `displayLabel`
 * so that `enabledPlugins["plugin@name"]` keys match consistently.
 *
 * Both the nested form (`source: { source, repo|url }`) and the flat form
 * (`source: 'github', repo: ...`) are accepted.
 */
export interface IExtraMarketplaceObjectEntry {
	readonly name?: string;
	readonly source?: string | { readonly source?: string; readonly repo?: string; readonly url?: string; readonly ref?: string };
	readonly repo?: string;
	readonly url?: string;
	readonly ref?: string;
	readonly autoUpdate?: boolean;
}

export function parseMarketplaceObjectEntry(entry: IExtraMarketplaceObjectEntry): IMarketplaceReference | undefined {
	let sourceType: string | undefined;
	let repo: string | undefined;
	let url: string | undefined;
	let ref: string | undefined;

	if (entry.source && typeof entry.source === 'object') {
		const nested = entry.source;
		sourceType = nested.source;
		repo = nested.repo;
		url = nested.url;
		ref = nested.ref;
	} else {
		sourceType = entry.source;
		repo = entry.repo;
		url = entry.url;
		ref = entry.ref;
	}

	let parsed: IMarketplaceReference | undefined;
	if (sourceType === 'github' && typeof repo === 'string') {
		parsed = parseMarketplaceReference(appendMarketplaceRef(repo, ref));
	} else if (sourceType === 'git' && typeof url === 'string') {
		parsed = parseMarketplaceReference(appendMarketplaceRef(url, ref));
	}

	if (parsed && typeof entry.name === 'string' && entry.name.length > 0) {
		parsed = { ...parsed, displayLabel: entry.name };
	}
	if (parsed && typeof entry.autoUpdate === 'boolean') {
		parsed = { ...parsed, autoUpdate: entry.autoUpdate };
	}
	return parsed;
}

function appendMarketplaceRef(value: string, ref: string | undefined): string {
	if (!ref) {
		return value;
	}
	const fragmentIndex = value.indexOf('#');
	const base = fragmentIndex === -1 ? value : value.slice(0, fragmentIndex);
	return `${base}#${ref}`;
}

/**
 * Merges two sets of marketplace references, deduplicating by canonical ID.
 * The first set takes precedence when IDs collide.
 */
export function deduplicateMarketplaceReferences(primary: readonly IMarketplaceReference[], secondary: readonly IMarketplaceReference[]): IMarketplaceReference[] {
	const byCanonicalId = new Map<string, IMarketplaceReference>();
	for (const ref of primary) {
		byCanonicalId.set(ref.canonicalId, ref);
	}
	for (const ref of secondary) {
		if (!byCanonicalId.has(ref.canonicalId)) {
			byCanonicalId.set(ref.canonicalId, ref);
		}
	}
	return [...byCanonicalId.values()];
}

export function parseProviderMarketplaceReference(source: string): IMarketplaceReference | undefined {
	const labeledSource = /^(?:GitHub|URL):\s*(?<source>.+)$/.exec(source)?.groups?.source;
	return parseMarketplaceReference(labeledSource ?? source);
}

/**
 * Turns an absolute local path into the `file://` URI that
 * {@link parseMarketplaceReference} accepts for a local marketplace. Other
 * values are returned trimmed.
 *
 * Windows paths (`C:\...`, `\\server\share\...`) and POSIX paths (`/...`) are
 * both recognized, whatever the local OS, because the marketplace may belong
 * to an agent host on another OS.
 */
export function normalizeMarketplaceSource(value: string): string {
	const trimmed = value.trim();
	if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
		return URI.from({ scheme: Schemas.file, path: `/${trimmed.replace(/\\/g, '/')}` }).toString();
	}
	const uncPath = /^[\\/]{2}([^\\/]+)([\\/].*)?$/.exec(trimmed);
	if (uncPath) {
		return URI.from({ scheme: Schemas.file, authority: uncPath[1], path: uncPath[2]?.replace(/\\/g, '/') || '/' }).toString();
	}
	if (trimmed.startsWith('/')) {
		return URI.from({ scheme: Schemas.file, path: trimmed }).toString();
	}
	return trimmed;
}

export function parseMarketplaceReference(value: string): IMarketplaceReference | undefined {
	const rawValue = value.trim();
	if (!rawValue) {
		return undefined;
	}

	const uriReference = parseUriMarketplaceReference(rawValue);
	if (uriReference) {
		return uriReference;
	}

	const scpReference = parseScpMarketplaceReference(rawValue);
	if (scpReference) {
		return scpReference;
	}

	const shorthandMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:#(.+))?$/.exec(rawValue);
	if (shorthandMatch) {
		const owner = shorthandMatch[1];
		const repo = shorthandMatch[2];
		const ref = shorthandMatch[3];
		if (!isValidCacheSegments([owner, repo, ...getRefCacheSegments(ref)])) {
			return undefined;
		}
		return {
			rawValue,
			displayLabel: rawValue,
			cloneUrl: `https://github.com/${owner}/${repo}.git`,
			canonicalId: getGitHubCanonicalId(owner, repo, ref),
			cacheSegments: ['github.com', owner, repo, ...getRefCacheSegments(ref)],
			kind: MarketplaceReferenceKind.GitHubShorthand,
			ref,
			githubRepo: `${owner}/${repo}`,
		};
	}

	return undefined;
}

function parseUriMarketplaceReference(rawValue: string): IMarketplaceReference | undefined {
	let uri: URI;
	try {
		uri = URI.parse(rawValue);
	} catch {
		return undefined;
	}

	const scheme = uri.scheme.toLowerCase();
	if (scheme === 'file' && /^file:\/\//i.test(rawValue)) {
		if (uri.fragment) {
			return undefined;
		}
		const localRepositoryUri = URI.file(uri.fsPath);
		return {
			rawValue,
			displayLabel: localRepositoryUri.fsPath,
			cloneUrl: rawValue,
			canonicalId: `file:${localRepositoryUri.toString().toLowerCase()}`,
			cacheSegments: [],
			kind: MarketplaceReferenceKind.LocalFileUri,
			localRepositoryUri,
		};
	}

	if (scheme !== 'http' && scheme !== 'https' && scheme !== 'ssh') {
		return undefined;
	}

	if (!uri.authority) {
		return undefined;
	}

	const ref = uri.fragment || undefined;
	const cloneUri = uri.fragment ? uri.with({ fragment: '' }) : uri;
	const sanitizedAuthority = sanitizePathSegment(uri.authority.toLowerCase());
	if (!isValidCacheSegments([sanitizedAuthority, ...getRefCacheSegments(ref)])) {
		return undefined;
	}
	const trimmedPath = uri.path.replace(/\/+/g, '/').replace(/\/+$/g, '').replace(/^\/+/, '');

	// Host-only marketplace endpoint (e.g. `https://plugins.internal.example.com`).
	// The ADR allows any string for `git.url`, so a URL without a repo path is
	// treated as a marketplace registry endpoint identified by host alone.
	if (!trimmedPath) {
		return {
			rawValue,
			displayLabel: rawValue,
			cloneUrl: cloneUri.toString(),
			canonicalId: appendRefSuffix(`git:${uri.authority.toLowerCase()}/`, ref),
			cacheSegments: [sanitizedAuthority, ...getRefCacheSegments(ref)],
			kind: MarketplaceReferenceKind.GitUri,
			ref,
		};
	}

	const gitSuffix = '.git';
	const pathHasGitSuffix = trimmedPath.toLowerCase().endsWith(gitSuffix);
	const pathWithoutGit = pathHasGitSuffix ? trimmedPath.slice(0, trimmedPath.length - gitSuffix.length) : trimmedPath;
	if (hasDotSegments(trimmedPath) || hasDotSegments(pathWithoutGit)) {
		return undefined;
	}
	const pathSegments = pathWithoutGit.split('/').map(sanitizePathSegment);
	if (!isValidCacheSegments(pathSegments)) {
		return undefined;
	}
	// Generic Git hosts can have case-sensitive paths; only GitHub identities are case-folded.
	const canonicalPath = pathHasGitSuffix ? trimmedPath : `${trimmedPath}${gitSuffix}`;

	// Extract githubRepo for GitHub URLs so the editor can render a clickable link
	const githubRepo = extractGitHubRepo(uri.authority, pathWithoutGit);

	// Normalize github.com/<owner>/<repo>[.git] URLs to the same canonical id
	// the shorthand parser emits, so policy trust comparisons (which match by
	// canonicalId) treat both forms as the same marketplace.
	let canonicalId: string;
	if (githubRepo) {
		const [owner, repo] = githubRepo.split('/');
		canonicalId = getGitHubCanonicalId(owner, repo, ref);
	} else {
		canonicalId = appendRefSuffix(`git:${uri.authority.toLowerCase()}/${canonicalPath}`, ref);
	}

	return {
		rawValue,
		displayLabel: rawValue,
		cloneUrl: cloneUri.toString(),
		canonicalId,
		cacheSegments: [sanitizedAuthority, ...pathSegments, ...getRefCacheSegments(ref)],
		kind: MarketplaceReferenceKind.GitUri,
		ref,
		githubRepo,
	};
}

function parseScpMarketplaceReference(rawValue: string): IMarketplaceReference | undefined {
	const match = /^([^@\s]+)@([^:\s]+):(.+?\.git)(?:#(.+))?$/i.exec(rawValue);
	if (!match) {
		return undefined;
	}

	const gitSuffix = '.git';
	const authority = match[2];
	const pathWithGit = match[3].replace(/^\/+/, '');
	const ref = match[4];
	if (!pathWithGit.toLowerCase().endsWith(gitSuffix)) {
		return undefined;
	}

	const pathWithoutGit = pathWithGit.slice(0, -gitSuffix.length);
	if (hasDotSegments(pathWithGit) || hasDotSegments(pathWithoutGit)) {
		return undefined;
	}
	const pathSegments = pathWithoutGit.split('/').map(sanitizePathSegment);
	const cacheSegments = [sanitizePathSegment(authority.toLowerCase()), ...pathSegments, ...getRefCacheSegments(ref)];
	if (!isValidCacheSegments(cacheSegments)) {
		return undefined;
	}
	const githubRepo = extractGitHubRepo(authority, pathWithoutGit);

	// Normalize git@github.com:<owner>/<repo>.git to the same canonical id the
	// shorthand parser emits (see parseUriMarketplaceReference for rationale).
	let canonicalId: string;
	if (githubRepo) {
		const [owner, repo] = githubRepo.split('/');
		canonicalId = getGitHubCanonicalId(owner, repo, ref);
	} else {
		canonicalId = appendRefSuffix(`git:${authority.toLowerCase()}/${pathWithGit}`, ref);
	}

	return {
		rawValue,
		displayLabel: rawValue,
		cloneUrl: `${match[1]}@${authority}:${pathWithGit}`,
		canonicalId,
		cacheSegments,
		kind: MarketplaceReferenceKind.GitUri,
		ref,
		githubRepo,
	};
}

function extractGitHubRepo(authority: string, pathWithoutGit: string): string | undefined {
	if (authority.toLowerCase() !== 'github.com') {
		return undefined;
	}
	const parts = pathWithoutGit.split('/');
	if (parts.length === 2 && parts[0] && parts[1]) {
		return `${parts[0]}/${parts[1]}`;
	}
	return undefined;
}

function getGitHubCanonicalId(owner: string, repo: string, ref?: string): string {
	return appendRefSuffix(`github:${owner.toLowerCase()}/${repo.toLowerCase()}`, ref);
}

function appendRefSuffix(canonicalId: string, ref: string | undefined): string {
	return ref ? `${canonicalId}#${encodeURIComponent(ref)}` : canonicalId;
}

function getRefCacheSegments(ref: string | undefined): string[] {
	return ref ? [`ref_${encodeURIComponent(ref)}`] : [];
}

function sanitizePathSegment(value: string): string {
	return value.replace(/[\\/:*?"<>|]/g, '_');
}

function hasDotSegments(path: string): boolean {
	return path.split(/[\\/]/).some(segment => segment === '.' || segment === '..');
}

function isValidCacheSegments(segments: readonly string[], windows = isWindows && !isWeb): boolean {
	return segments.every(segment => !hasDotSegments(segment)
		&& (!windows || !segment || (isValidBasename(segment, true) && !/[\u0000-\u001f\u007f]/.test(segment))));
}

export function gitRevisionCacheSuffix(ref?: string, sha?: string): string[] {
	const segments = sha ? [`sha_${sanitizePathSegment(sha)}`] : ref ? [`ref_${sanitizePathSegment(ref)}`] : [];
	if (!isValidCacheSegments(segments)) {
		throw new Error(localize('invalidPluginCacheSegments', "Invalid plugin cache path '{0}'.", segments.join('/')));
	}
	return segments;
}

export function getGitUrlCacheSegments(url: string): string[] {
	let path: string;
	let segments: string[];
	try {
		const parsed = URI.parse(url);
		path = parsed.path;
		const authority = sanitizePathSegment(parsed.authority || 'unknown').toLowerCase();
		const pathPart = path.replace(/^\/+/, '').replace(/\.git$/i, '').replace(/\/+$/g, '');
		segments = [authority, ...pathPart.split('/').map(sanitizePathSegment)];
	} catch {
		path = /^[^@\s]+@[^:\s]+:(?<path>.+)$/.exec(url)?.groups?.path ?? url;
		segments = ['git', sanitizePathSegment(url)];
	}
	if (hasDotSegments(path) || !isValidCacheSegments(segments)) {
		throw new Error(localize('invalidPluginCacheSegments', "Invalid plugin cache path '{0}'.", url));
	}
	return segments;
}

/** Resolves remote plugin cache segments without permitting traversal or the cache root itself. */
export function getPluginCacheUri(cacheRoot: URI, segments: readonly string[]): URI {
	if (!isValidCacheSegments(segments, cacheRoot.scheme === Schemas.file && isWindows)) {
		throw new Error(localize('invalidPluginCacheSegments', "Invalid plugin cache path '{0}'.", segments.join('/')));
	}
	return validatePluginCacheUri(cacheRoot, joinPath(cacheRoot, ...segments));
}

/** Validates computed and persisted remote repository locations before filesystem access. */
export function validatePluginCacheUri(cacheRoot: URI, resource: URI): URI {
	// Revived URI caches must not override the structural path we validate.
	const directory = removeTrailingPathSeparator(normalizePath(URI.from(resource)));
	const root = removeTrailingPathSeparator(normalizePath(URI.from(cacheRoot)));
	const windows = root.scheme === Schemas.file && isWindows;
	const comparer = windows ? extUriIgnorePathCase : extUri;
	const relative = comparer.relativePath(root, directory);
	if (!comparer.isEqualOrParent(directory, root) || comparer.isEqual(directory, root)
		|| (windows && (relative === undefined || !isValidCacheSegments(relative.split('/'), true)))) {
		throw new Error(localize('invalidPluginCachePath', "Invalid plugin cache path '{0}'.", resource.toString()));
	}
	return directory;
}

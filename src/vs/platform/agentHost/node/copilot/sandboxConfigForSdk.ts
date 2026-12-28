/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { homedir } from 'os';
import { posix, win32 } from '../../../../base/common/path.js';
import { OperatingSystem } from '../../../../base/common/platform.js';
import { normalizePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { AgentSandboxEnabledValue, type IAgentSandboxMaskedCredentials, normalizeSandboxFileSystemPath } from '../../../sandbox/common/settings.js';
import { AgentHostSandboxKey, type ISandboxConfigValue } from '../../common/sandboxConfigSchema.js';
import type { ISessionSandboxPolicy } from '../../common/meta/agentSandboxPolicyMeta.js';

/**
 * ToDo: This will be removed as the SDK's built-in sandbox configuration types are exported.
 */
export interface SandboxConfig {
	/** Whether sandboxing is enabled for the session. */
	enabled: boolean;

	/** Whether MCP servers run inside the sandbox. */
	sandboxMcpServers?: boolean;

	/** Whether LSP servers run inside the sandbox. */
	sandboxLspServers?: boolean;

	/** Whether all sandbox restrictions can be bypassed. */
	allowBypass?: boolean;

	/** Automatically grant read/write access to the current working directory. */
	addCurrentWorkingDirectory?: boolean;

	/** Automatically grant access to common developer tools and caches. */
	allowDevToolAccess?: boolean;

	/** Credential injection available while sandboxing is enabled. */
	auth?: SandboxAuthConfig;

	/** Environment credentials masked by the sandbox and injected at authorized HTTPS hosts. */
	credentials?: Required<IAgentSandboxMaskedCredentials>;

	/** User-defined filesystem, network, and macOS policies. */
	userPolicy?: SandboxUserPolicy;
}

export interface SandboxAuthConfig {
	/** Inject credentials for authenticated Git operations. */
	git?: boolean;

	/** Export GH_TOKEN for GitHub CLI operations. */
	gh?: boolean;
}

export interface SandboxUserPolicy {
	filesystem?: SandboxFilesystemPolicy;
	network?: SandboxNetworkPolicy;

	/** Only relevant on macOS. */
	seatbelt?: SandboxSeatbeltPolicy;
}

export interface SandboxFilesystemPolicy {
	/** Paths that sandboxed processes can read and write. */
	readwritePaths?: string[];

	/** Paths that sandboxed processes can only read. */
	readonlyPaths?: string[];

	/** Paths that sandboxed processes cannot access. */
	deniedPaths?: string[];

	/** Whether to clear the filesystem policy when the session exits. */
	clearPolicyOnExit?: boolean;
}

export interface SandboxNetworkPolicy {
	/** Whether outbound network connections are permitted. */
	allowOutbound?: boolean;

	/** Whether localhost and local-network connections are permitted. */
	allowLocalNetwork?: boolean;

	/** Hosts that sandboxed processes are allowed to connect to. */
	allowedHosts?: string[];

	/** Hosts that sandboxed processes are blocked from connecting to. */
	blockedHosts?: string[];

	/** Optional proxy used by sandboxed processes. */
	proxy?: SandboxNetworkProxyPolicy;
}

export interface SandboxNetworkProxyPolicy {
	/** HTTP or HTTPS proxy URL. */
	url: string;

	/** Optional proxy username. */
	username?: string;

	/** Optional proxy password or secret/environment reference. */
	password?: string;
}

export interface SandboxSeatbeltPolicy {
	/** Whether macOS Keychain access is permitted. */
	keychainAccess?: boolean;
}

/**
 * Translate the AgentHost's normalized host-side sandbox configuration into the
 * opaque `sandboxConfig` shape the Copilot SDK forwards to the runtime
 * via `session.options.update`.
 *
 * Optional capabilities without a host setting are left to the runtime:
 *  - Path precedence: `deniedPaths` > `readonlyPaths` > `readwritePaths`.
 *    Each path appears in exactly one of `deniedPaths` / `readonlyPaths` /
 *    `readwritePaths`.
 *  - Network: the separate `allowNetwork` policy opens outbound to everything,
 *    while configured domain allow/deny lists are forwarded as host rules.
 *
 * All platforms share enablement and user-configured paths; legacy per-OS paths are ignored.
 * Optional toggles are forwarded only when supplied; absent values use runtime defaults.
 * Credential authentication defaults to enabled and uses the effective Copilot-only preferences.
 *
 * `extraReadonlyPaths` grants read access to application contents, session attachments,
 * generated shell init scripts and applied plugin resources, unless a managed read-only list is present.
 *
 * `attachedPaths` grants read-only access to the exact files and folders the
 * user attached to the chat; see {@link resolveAttachedPathGrants}.
 *
 * `additionalWorkingDirectories` grants read/write access to non-primary local
 * workspace roots unless a managed read/write list is present, respecting
 * existing denied and read-only paths.
 */
export function buildSandboxConfigForSdk(
	platform: NodeJS.Platform,
	sandbox: ISandboxConfigValue | undefined,
	extraReadonlyPaths?: readonly string[],
	managedPolicy?: ISessionSandboxPolicy,
	attachedPaths?: ISandboxAttachedPaths,
	extensionHome?: URI,
	additionalWorkingDirectories?: readonly string[],
	extraDeniedPaths?: readonly string[],
): SandboxConfig | undefined {
	const enabledRaw = sandbox?.[AgentHostSandboxKey.Enabled];
	if (enabledRaw !== AgentSandboxEnabledValue.On) {
		return undefined;
	}

	const os = toOperatingSystem(platform);
	const { denied, readonly, readwrite } = resolveUserPaths(sandbox, os, getExtensionSandboxDefaults(platform, extensionHome), managedPolicy, additionalWorkingDirectories);
	for (const path of extraDeniedPaths ?? []) {
		const raw = normalizeSandboxFileSystemPath(path, os);
		const p = escapeSandboxPolicyPath(normalizePathForPlatform(raw, os));
		const comparable = normalizeComparableConcretePath(raw, os);
		if (![...denied].some(existing => normalizeComparablePolicyPath(existing, os) === comparable)) {
			denied.add(p);
		}
		for (const existing of readonly) {
			if (normalizeComparablePolicyPath(existing, os) === comparable) {
				readonly.delete(existing);
			}
		}
		for (const existing of readwrite) {
			if (normalizeComparablePolicyPath(existing, os) === comparable) {
				readwrite.delete(existing);
			}
		}
	}
	// User denies win over host-generated read grants; existing read/write grants are preserved.
	for (const path of managedPolicy?.readonlyPaths !== undefined ? [] : extraReadonlyPaths ?? []) {
		const p = normalizeSandboxFileSystemPath(path, os);
		const comparable = normalizeComparableConcretePath(p, os);
		if (![...denied].some(existing => normalizeComparablePolicyPath(existing, os) === comparable)
			&& ![...readonly].some(existing => normalizeComparablePolicyPath(existing, os) === comparable)
			&& ![...readwrite].some(existing => normalizeComparablePolicyPath(existing, os) === comparable)) {
			readonly.add(p);
		}
	}
	for (const path of partitionAttachedPaths(os, sandbox, { denied, readonly, readwrite }, managedPolicy, attachedPaths).granted) {
		readonly.add(path);
	}

	const allowNetwork = sandbox?.[AgentHostSandboxKey.AllowNetwork];
	const allowLocalNetwork = sandbox?.[AgentHostSandboxKey.AllowLocalNetwork];
	const allowedHosts = sandbox?.[AgentHostSandboxKey.AllowedNetworkDomains];
	const blockedHosts = sandbox?.[AgentHostSandboxKey.DeniedNetworkDomains];
	const allowBypass = sandbox?.[AgentHostSandboxKey.AllowUnsandboxedCommands];
	const sandboxMcpServers = sandbox?.[AgentHostSandboxKey.SandboxMcpServers];
	const sandboxLspServers = sandbox?.[AgentHostSandboxKey.SandboxLspServers];
	const allowDevToolAccess = sandbox?.[AgentHostSandboxKey.AllowDevToolAccess];
	const maskedCredentials = sandbox?.[AgentHostSandboxKey.MaskedCredentials];
	const sandboxConfig: SandboxConfig = {
		enabled: true,
		addCurrentWorkingDirectory: sandbox?.[AgentHostSandboxKey.AddCurrentWorkingDirectory] ?? true,
		...(sandboxMcpServers !== undefined ? { sandboxMcpServers } : {}),
		...(sandboxLspServers !== undefined ? { sandboxLspServers } : {}),
		...(allowDevToolAccess !== undefined ? { allowDevToolAccess } : {}),
		...(allowBypass !== undefined ? { allowBypass } : {}),
		auth: {
			git: sandbox?.[AgentHostSandboxKey.AuthenticateGit] ?? true,
			gh: sandbox?.[AgentHostSandboxKey.AuthenticateGh] ?? true,
		},
		...(maskedCredentials !== undefined ? { credentials: { envVars: maskedCredentials.envVars ?? {} } } : {}),
		userPolicy: {
			...(denied.size || readonly.size || readwrite.size ? {
				filesystem: {
					...(denied.size ? { deniedPaths: toSdkPaths(denied, managedPolicy?.deniedPaths, os) } : {}),
					...(readonly.size ? { readonlyPaths: toSdkPaths(readonly, managedPolicy?.readonlyPaths, os) } : {}),
					...(readwrite.size ? { readwritePaths: toSdkPaths(readwrite, managedPolicy?.readwritePaths, os) } : {}),
				},
			} : {}),
			...(typeof allowNetwork === 'boolean' || allowLocalNetwork !== undefined || allowedHosts?.length || blockedHosts?.length ? {
				network: {
					...(typeof allowNetwork === 'boolean' ? { allowOutbound: allowNetwork } : {}),
					...(allowLocalNetwork !== undefined ? { allowLocalNetwork } : {}),
					...(allowedHosts?.length || blockedHosts?.length ? {
						allowedHosts: [...(allowedHosts ?? [])],
						blockedHosts: [...(blockedHosts ?? [])],
					} : {}),
				},
			} : {}),
		},
	};
	return sandboxConfig;
}

/** Files and folders the user attached to a chat, as local paths of the executing Agent Host. */
export interface ISandboxAttachedPaths {
	/** The exact attached files and folders. */
	readonly paths: readonly string[];
	/** The working directory the runtime grants read/write when `addCurrentWorkingDirectory` is on. */
	readonly workingDirectory?: string;
	/** Further working directories the session was launched with; granted read/write unless restricted by policy. */
	readonly additionalWorkingDirectories?: readonly string[];
}

/** How the sandbox treats the paths of the user's attachments. */
export interface ISandboxAttachedPathGrants {
	/** Paths added to `readonlyPaths`. */
	readonly granted: readonly string[];
	/** Paths the effective policy keeps unreadable: under a denied path, or outside a managed read-only list. */
	readonly blocked: readonly string[];
	/** Folders not granted because they contain a writable folder, which a read-only grant could make read-only. */
	readonly containsWritable: readonly string[];
}

/**
 * Resolves read-only grants for user-attached files and folders.
 *
 * Attaching a file or folder is explicit consent to let the agent read exactly
 * that path, so it is granted read-only for the chat. The grant never widens
 * the policy beyond that:
 *  - A path that is, or is inside, a denied path stays denied.
 *  - When the managed policy defines a read-only list, attachments are not
 *    added: the host must not widen an administrator's allowlist.
 *  - A path already readable (inside a read-only or read/write grant, or the
 *    granted working directory) is left alone, so a granted read-only entry
 *    never downgrades a writable file.
 *  - A folder that contains a writable folder (the working directory, an
 *    additional working directory, or a read/write path) is not granted, so
 *    the read-only entry can't make that folder read-only.
 *
 * Paths are compared after resolving `.` and `..` segments with `platform`'s
 * path rules, and granted in that normalized form.
 *
 * Returns no grants when sandboxing is off.
 */
export function resolveAttachedPathGrants(
	platform: NodeJS.Platform,
	sandbox: ISandboxConfigValue | undefined,
	managedPolicy: ISessionSandboxPolicy | undefined,
	attachedPaths: ISandboxAttachedPaths | undefined,
	extensionHome?: URI,
): ISandboxAttachedPathGrants {
	if (sandbox?.[AgentHostSandboxKey.Enabled] !== AgentSandboxEnabledValue.On) {
		return { granted: [], blocked: [], containsWritable: [] };
	}
	const os = toOperatingSystem(platform);
	return partitionAttachedPaths(os, sandbox, resolveUserPaths(sandbox, os, getExtensionSandboxDefaults(platform, extensionHome), managedPolicy), managedPolicy, attachedPaths);
}

/**
 * Checks whether the effective sandbox policy blocks reading `sourceUri` (or its canonical symlink
 * target). Returns the normalized blocked path for `sourceUri` when blocked, or `undefined` when
 * readable or when sandboxing is off.
 *
 * When a readable root (such as `/var/folders/...` on macOS) itself passes through a symlink, that
 * root is canonicalized alongside `sourceUri` so legitimate files inside symlinked roots stay
 * readable while symlinks escaping to a denied or non-allowlisted target are blocked.
 */
export async function resolveBlockedSourcePath(
	platform: NodeJS.Platform,
	sandbox: ISandboxConfigValue | undefined,
	managedPolicy: ISessionSandboxPolicy | undefined,
	attachedPaths: ISandboxAttachedPaths | undefined,
	sourceUri: URI,
	resolveRealPath: (path: string) => Promise<string>,
	extensionHome?: URI,
	env?: Readonly<Record<string, string | undefined>>,
): Promise<string | undefined> {
	if (sandbox?.[AgentHostSandboxKey.Enabled] !== AgentSandboxEnabledValue.On) {
		return undefined;
	}
	const os = toOperatingSystem(platform);
	const userPaths = resolveUserPaths(
		sandbox,
		os,
		getExtensionSandboxDefaults(platform, extensionHome),
		managedPolicy,
		attachedPaths?.additionalWorkingDirectories,
		env,
	);
	const sourcePath = normalizePathForPlatform(normalizeSandboxFileSystemPath(toSandboxFileSystemPath(normalizePath(sourceUri), platform), os), os);

	const primaryWorkingDirectories = attachedPaths?.workingDirectory && (sandbox?.[AgentHostSandboxKey.AddCurrentWorkingDirectory] ?? true)
		? [normalizeSandboxFileSystemPath(attachedPaths.workingDirectory, os)]
		: [];
	const expandedReadableRoots = [
		...[...userPaths.readonly, ...userPaths.readwrite].map(root => expandSandboxPolicyPath(root, os, env)),
		...primaryWorkingDirectories,
	];
	const expandedDeniedRoots = [...userPaths.denied].map(denied => expandSandboxPolicyPath(denied, os, env));

	if (expandedDeniedRoots.some(denied => isConcretePathEqualOrInside(sourcePath, denied, os))) {
		return sourcePath;
	}
	const lexicalContainingRoots = expandedReadableRoots.filter(root => isConcretePathEqualOrInside(sourcePath, root, os));
	if (lexicalContainingRoots.length === 0 && managedPolicy?.readonlyPaths !== undefined) {
		return sourcePath;
	}

	let canonicalRaw: string;
	try {
		canonicalRaw = await resolveRealPath(sourceUri.fsPath);
	} catch {
		return sourcePath;
	}
	const canonicalPath = normalizePathForPlatform(normalizeSandboxFileSystemPath(toSandboxFileSystemPath(normalizePath(URI.file(canonicalRaw)), platform), os), os);
	const sameAsSource = normalizeComparableConcretePath(canonicalPath, os) === normalizeComparableConcretePath(sourcePath, os);

	if (!sameAsSource && expandedDeniedRoots.some(denied => isConcretePathEqualOrInside(canonicalPath, denied, os))) {
		return sourcePath;
	}
	for (const expandedDenied of expandedDeniedRoots) {
		if (!isAbsolutePathForPlatform(expandedDenied, os)) {
			continue;
		}
		try {
			const canonicalDenied = await resolveRealPath(URI.file(expandedDenied).fsPath);
			const canonicalDeniedPath = normalizePathForPlatform(normalizeSandboxFileSystemPath(toSandboxFileSystemPath(normalizePath(URI.file(canonicalDenied)), platform), os), os);
			if (isConcretePathEqualOrInside(canonicalPath, canonicalDeniedPath, os)) {
				return sourcePath;
			}
		} catch {
			// Denied path may not exist on disk; lexical check above still applies.
		}
	}

	if (sameAsSource || managedPolicy?.readonlyPaths === undefined) {
		return undefined;
	}
	if (expandedReadableRoots.some(root => isConcretePathEqualOrInside(canonicalPath, root, os))) {
		return undefined;
	}
	for (const expandedRoot of lexicalContainingRoots) {
		if (!isAbsolutePathForPlatform(expandedRoot, os)) {
			continue;
		}
		try {
			const canonicalRoot = await resolveRealPath(URI.file(expandedRoot).fsPath);
			const canonicalRootPath = normalizePathForPlatform(normalizeSandboxFileSystemPath(toSandboxFileSystemPath(normalizePath(URI.file(canonicalRoot)), platform), os), os);
			if (isConcretePathEqualOrInside(canonicalPath, canonicalRootPath, os)) {
				return undefined;
			}
		} catch {
			// Unresolvable root cannot confirm canonical containment.
		}
	}
	return sourcePath;
}

/** Whether concrete `path` equals or is inside any policy entry in `policyPaths`. */
export function isPathInSandboxPolicyList(
	platform: NodeJS.Platform,
	path: string,
	policyPaths: readonly string[],
	env?: Readonly<Record<string, string | undefined>>,
): boolean {
	const os = toOperatingSystem(platform);
	const comparablePath = normalizeComparableConcretePath(normalizeSandboxFileSystemPath(path, os), os);
	return policyPaths.some(entry => isComparableEqualOrInside(comparablePath, normalizeComparablePolicyPath(entry, os, env), os));
}

interface IResolvedUserPaths {
	readonly denied: Set<string>;
	readonly readonly: Set<string>;
	readonly readwrite: Set<string>;
}

function toOperatingSystem(platform: NodeJS.Platform): OperatingSystem {
	return platform === 'win32' ? OperatingSystem.Windows : platform === 'darwin' ? OperatingSystem.Macintosh : OperatingSystem.Linux;
}

export function getCopilotExtensionDataDirectory(copilotHome: URI): URI {
	return URI.joinPath(copilotHome, 'extension-data');
}

function getExtensionSandboxDefaults(platform: NodeJS.Platform, extensionHome: URI | undefined): string[] {
	return extensionHome ? [toSandboxFileSystemPath(getCopilotExtensionDataDirectory(extensionHome), platform)] : [];
}

function resolveUserPaths(
	sandbox: ISandboxConfigValue | undefined,
	os: OperatingSystem,
	extensionReadwritePaths: readonly string[],
	managedPolicy: ISessionSandboxPolicy | undefined,
	additionalWorkingDirectories?: readonly string[],
	env?: Readonly<Record<string, string | undefined>>,
): IResolvedUserPaths {
	const fs = sandbox?.[AgentHostSandboxKey.UserConfiguredPaths];
	const denied = new Set((fs?.deniedPaths ?? []).map(path => normalizeSandboxFileSystemPath(path, os)));
	const readonly = new Set<string>();
	const readwrite = new Set<string>();
	for (const path of fs?.readonlyPaths ?? []) {
		const p = normalizeSandboxFileSystemPath(path, os);
		if (!denied.has(p)) {
			readonly.add(p);
		}
	}
	for (const path of fs?.readwritePaths ?? []) {
		const p = normalizeSandboxFileSystemPath(path, os);
		if (!denied.has(p) && !readonly.has(p)) {
			readwrite.add(p);
		}
	}
	if (managedPolicy?.readwritePaths === undefined) {
		for (const path of extensionReadwritePaths) {
			const p = normalizeSandboxFileSystemPath(path, os);
			const comparableP = normalizeComparableConcretePath(p, os);
			if (![...denied, ...readonly].some(root => {
				const comparableRoot = normalizeComparablePolicyPath(root, os, env);
				return isComparableEqualOrInside(comparableP, comparableRoot, os) || isComparableEqualOrInside(comparableRoot, comparableP, os);
			})) {
				readwrite.add(p);
			}
		}
		for (const path of additionalWorkingDirectories ?? []) {
			if (!path) {
				continue;
			}
			const raw = normalizeSandboxFileSystemPath(path, os);
			const p = escapeSandboxPolicyPath(normalizePathForPlatform(raw, os));
			const comparableP = normalizeComparableConcretePath(raw, os);
			if (![...denied, ...readonly].some(root => isComparableEqualOrInside(comparableP, normalizeComparablePolicyPath(root, os, env), os))
				&& ![...readwrite].some(existing => comparableP === normalizeComparablePolicyPath(existing, os, env))) {
				readwrite.add(p);
			}
		}
	}
	return { denied, readonly, readwrite };
}

/** The runtime checks managed paths verbatim, even when multiple spellings share one Windows comparison key. */
function toSdkPaths(paths: ReadonlySet<string>, managedPaths: readonly string[] | undefined, os: OperatingSystem): string[] {
	if (os !== OperatingSystem.Windows || !managedPaths?.length) {
		return [...paths];
	}
	const managedByPath = Map.groupBy(new Set(managedPaths), path => normalizeSandboxFileSystemPath(path, os));
	return [...paths].flatMap(path => managedByPath.get(path) ?? path);
}

function partitionAttachedPaths(
	os: OperatingSystem,
	sandbox: ISandboxConfigValue | undefined,
	userPaths: IResolvedUserPaths,
	managedPolicy: ISessionSandboxPolicy | undefined,
	attachedPaths: ISandboxAttachedPaths | undefined,
	env?: Readonly<Record<string, string | undefined>>,
): ISandboxAttachedPathGrants {
	const granted: string[] = [];
	const blocked: string[] = [];
	const containsWritable: string[] = [];
	if (!attachedPaths?.paths.length) {
		return { granted, blocked, containsWritable };
	}
	const workingDirectories = [
		...(attachedPaths.workingDirectory && (sandbox?.[AgentHostSandboxKey.AddCurrentWorkingDirectory] ?? true) ? [attachedPaths.workingDirectory] : []),
		...attachedPaths.additionalWorkingDirectories ?? [],
	].map(path => normalizeComparableConcretePath(normalizeSandboxFileSystemPath(path, os), os));
	const comparableDenied = [...userPaths.denied].map(path => normalizeComparablePolicyPath(path, os, env));
	const comparableWritable = [...[...userPaths.readwrite].map(path => normalizeComparablePolicyPath(path, os, env)), ...workingDirectories];
	const comparableReadable = [...[...userPaths.readonly].map(path => normalizeComparablePolicyPath(path, os, env)), ...comparableWritable];
	for (const path of new Set(attachedPaths.paths.map(path => normalizePathForPlatform(normalizeSandboxFileSystemPath(path, os), os)))) {
		const comparablePath = normalizeComparableConcretePath(path, os);
		if (comparableDenied.some(denied => isComparableEqualOrInside(comparablePath, denied, os))) {
			blocked.push(path);
		} else if (comparableReadable.some(root => isComparableEqualOrInside(comparablePath, root, os))) {
			continue;
		} else if (comparableWritable.some(root => isComparableEqualOrInside(root, comparablePath, os))) {
			containsWritable.push(path);
		} else if (managedPolicy?.readonlyPaths !== undefined) {
			blocked.push(path);
		} else {
			granted.push(path);
		}
	}
	return { granted, blocked, containsWritable };
}

/** Escapes literal `$` characters so concrete filesystem paths are not expanded as policy variables. */
function escapeSandboxPolicyPath(path: string): string {
	return path.replace(/\$/g, () => '$$');
}

/** Resolves `.` and `..` segments and drops a trailing separator, using `os`'s path rules. */
function normalizePathForPlatform(path: string, os: OperatingSystem): string {
	const separator = os === OperatingSystem.Windows ? '\\' : '/';
	let result = os === OperatingSystem.Windows ? win32.normalize(path) : posix.normalize(path);
	while (result.length > 1 && result.endsWith(separator) && !/^[a-zA-Z]:\\$/.test(result)) {
		result = result.slice(0, -1);
	}
	return result;
}

function isAbsolutePathForPlatform(path: string, os: OperatingSystem): boolean {
	return os === OperatingSystem.Windows ? win32.isAbsolute(path) : posix.isAbsolute(path);
}

/**
 * Expands runtime sandbox policy path syntax (`~`, escaped `$$`, `${VAR}`, `${VAR:-default}`, and
 * `$VAR`) in a single pass so escaped `$$` produces a literal `$` without triggering variable
 * expansion. Windows `%VAR%` syntax is intentionally not expanded, matching the Copilot runtime's
 * policy resolver (so concrete filenames like `%USERNAME%.png` remain literal).
 */
function expandSandboxPolicyPath(value: string, os: OperatingSystem, env?: Readonly<Record<string, string | undefined>>): string {
	const envSource = env ?? process.env;
	const findEnv = (name: string): string | undefined => {
		const direct = envSource[name];
		if (direct !== undefined) {
			return direct;
		}
		if (os === OperatingSystem.Windows) {
			const upper = name.toUpperCase();
			for (const [key, val] of Object.entries(envSource)) {
				if (key.toUpperCase() === upper && val !== undefined) {
					return val;
				}
			}
		}
		return undefined;
	};
	const lookupEnv = (name: string): string | undefined => {
		const found = findEnv(name);
		if (found !== undefined && found.length > 0) {
			return found;
		}
		if (os === OperatingSystem.Windows) {
			const upper = name.toUpperCase();
			if (upper === 'HOME') {
				const userProfile = findEnv('USERPROFILE');
				return userProfile !== undefined && userProfile.length > 0 ? userProfile : homedir();
			}
			if (upper === 'USERPROFILE') {
				return homedir();
			}
		} else if (name === 'HOME') {
			return homedir();
		}
		return undefined;
	};

	const pattern = /\$\$|\$\{(?<braced>[A-Za-z_][A-Za-z0-9_]*)(?::-(?<fallback>[^}]*))?\}|\$(?<bare>[A-Za-z_][A-Za-z0-9_]*)/g;

	const expandedVars = value.replace(pattern, (match, ...args) => {
		if (match === '$$') {
			return '$';
		}
		const groups = args[args.length - 1] as { braced?: string; fallback?: string; bare?: string } | undefined;
		const name = groups?.braced ?? groups?.bare;
		if (!name) {
			return match;
		}
		const resolved = lookupEnv(name);
		if (resolved !== undefined) {
			return resolved;
		}
		if (groups?.fallback !== undefined && groups.fallback.length > 0) {
			return groups.fallback;
		}
		return match;
	});

	const normalized = normalizeSandboxFileSystemPath(expandedVars, os);
	const separator = os === OperatingSystem.Windows ? '\\' : '/';
	if (normalized === '~' || normalized.startsWith(`~${separator}`)) {
		const home = env ? (lookupEnv('HOME') ?? homedir()) : homedir();
		return normalizeSandboxFileSystemPath(home, os) + normalized.slice(1);
	}
	return normalized;
}

/** Normalizes a concrete filesystem path for comparison under `os` without expanding policy variables. */
function normalizeComparableConcretePath(value: string, os: OperatingSystem): string {
	const result = normalizePathForPlatform(value, os);
	return os === OperatingSystem.Linux ? result : result.toLowerCase();
}

/** Expands policy syntax and normalizes a sandbox policy path for comparison under `os`. */
function normalizeComparablePolicyPath(value: string, os: OperatingSystem, env?: Readonly<Record<string, string | undefined>>): string {
	return normalizeComparableConcretePath(expandSandboxPolicyPath(value, os, env), os);
}

/** Whether already-normalized comparable `path` equals or is inside `root`. */
function isComparableEqualOrInside(path: string, root: string, os: OperatingSystem): boolean {
	const separator = os === OperatingSystem.Windows ? '\\' : '/';
	return path === root || path.startsWith(root.endsWith(separator) ? root : root + separator);
}

/** Whether concrete `path` equals or is inside concrete `root`. */
function isConcretePathEqualOrInside(path: string, root: string, os: OperatingSystem): boolean {
	return isComparableEqualOrInside(normalizeComparableConcretePath(path, os), normalizeComparableConcretePath(root, os), os);
}

/**
 * The file system path of a `file` URI in `platform`'s syntax, matching what
 * `URI.fsPath` returns when the process runs on that platform. Sandbox paths are
 * compared with `platform`'s rules, so they must not take their syntax from the
 * process's OS through `URI.fsPath`.
 */
export function toSandboxFileSystemPath(uri: URI, platform: NodeJS.Platform): string {
	let path: string;
	if (uri.authority && uri.path.length > 1) {
		path = `//${uri.authority}${uri.path}`;
	} else if (/^\/[a-zA-Z]:/.test(uri.path)) {
		path = uri.path[1].toLowerCase() + uri.path.slice(2);
	} else {
		path = uri.path;
	}
	return platform === 'win32' ? path.replace(/\//g, '\\') : path;
}

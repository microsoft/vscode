/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parse as parseJSONC } from '../../../base/common/json.js';
import { cloneAndChange, equals as objectEquals } from '../../../base/common/objects.js';
import { isAbsolute } from '../../../base/common/path.js';
import { isWindows, OperatingSystem } from '../../../base/common/platform.js';
import { basename, extname, isEqualOrParent, joinPath, normalizePath, isEqual as isURLEquals, dirname, getComparisonKey } from '../../../base/common/resources.js';
import { escapeRegExpCharacters } from '../../../base/common/strings.js';
import { hasKey, Mutable } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { IFileService } from '../../files/common/files.js';
import { parseFrontMatter } from '../../../base/common/yaml.js';
import { IMcpRemoteServerConfiguration, IMcpServerConfiguration, IMcpStdioServerConfiguration, McpServerType } from '../../mcp/common/mcpPlatformTypes.js';
import { CustomizationType, McpServerStatus, type AgentCustomization, type HookCustomization, type McpServerCustomization, type PromptCustomization, type RuleCustomization, type SkillCustomization } from '../../agentHost/common/state/protocol/state.js';
import { DEFAULT_MCP_APP } from '../../agentHost/common/state/protocol/mcpAppDefaults.js';
import { customizationId } from '../../agentHost/common/state/sessionState.js';
import { withSkillArgumentHintMeta } from '../../agentHost/common/meta/skillCustomizationMeta.js';
import { toAgentCustomizationMeta } from '../../agentHost/common/meta/agentCustomizationMeta.js';
import { readAgentPluginManifest } from './agentPluginParser.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A single hook command to execute. Platform resolution happens at conversion time. */
export interface IParsedHookCommand {
	/** Cross-platform default command. */
	readonly command?: string;
	/** Windows-specific command. */
	readonly windows?: string;
	/** Linux-specific command. */
	readonly linux?: string;
	/** macOS-specific command. */
	readonly osx?: string;
	/** Working directory. */
	readonly cwd?: URI;
	/** Environment variables. */
	readonly env?: Record<string, string>;
	/** Timeout in seconds. */
	readonly timeout?: number;
	/** URI of the file this hook was defined in. */
	readonly sourceUri?: URI;
}

export namespace IParsedHookCommand {
	export function isEquals(a: IParsedHookCommand | undefined, b: IParsedHookCommand | undefined): boolean {
		if (a === b) {
			return true;
		}
		if (!a || !b) {
			return false;
		}
		return a.command === b.command
			&& a.windows === b.windows
			&& a.linux === b.linux
			&& a.osx === b.osx
			&& isURLEquals(a.cwd, b.cwd)
			&& objectEquals(a.env, b.env)
			&& a.timeout === b.timeout
			&& isURLEquals(a.sourceUri, b.sourceUri);
	}
}

/** A group of hooks for a single lifecycle event. */
export interface IParsedHookGroup {
	/** Canonical hook type identifier (e.g. `'SessionStart'`, `'PreToolUse'`). */
	readonly type: string;
	/** The commands to execute for this hook type. */
	readonly commands: readonly IParsedHookCommand[];
	/** URI where this hook is defined. */
	readonly uri: URI;
	/** Original key as it appears in the hook file. */
	readonly originalId: string;
	/**
	 * Protocol-level projection of this hook group as a child customization.
	 * Multiple groups parsed from the same file share the same `customization.id`
	 * so consumers can dedupe by id when collecting customizations.
	 */
	readonly customization: HookCustomization;
}

export interface IMcpServerDefinition {
	readonly name: string;
	readonly configuration: IMcpServerConfiguration;
	readonly defaultCwd?: URI;
	readonly uri: URI;
	/** Protocol-level projection of this MCP server as a child customization. */
	readonly customization: McpServerCustomization;
}

/** A named resource (skill, agent, command, or instruction) within a plugin. */
export interface INamedPluginResource {
	readonly uri: URI;
	readonly name: string;
	/**
	 * Optional short description, populated for resources whose readers
	 * parse it from the file's YAML frontmatter (e.g. agents).
	 */
	readonly description?: string;
}

/** A parsed agent resource with the frontmatter metadata shared by providers. */
export interface IAgentPluginResource extends INamedPluginResource {
	readonly model?: string;
	readonly models?: readonly string[];
	readonly reasoningEffort?: string;
	readonly modelPolicy?: 'preferred' | 'required';
	readonly assistedApprovalInstructions?: string;
	readonly argumentHint?: string;
	readonly welcomeMessage?: string;
	readonly tools?: readonly string[];
	readonly disableModelInvocation?: boolean;
	readonly disableUserInvocation?: boolean;
}

/** A parsed skill resource with normalized invocation metadata. */
interface ISkillPluginResource extends INamedPluginResource {
	readonly disableModelInvocation?: boolean;
	readonly disableUserInvocation?: boolean;
	/** The skill's frontmatter `argument-hint`, shown as placeholder text after its slash command. */
	readonly argumentHint?: string;
}

/** A parsed agent paired with its protocol-level child customization. */
export interface IParsedAgent extends IAgentPluginResource {
	readonly customization: AgentCustomization;
}

/** A parsed skill paired with its protocol-level child customization. */
export interface IParsedSkill extends ISkillPluginResource {
	readonly customization: SkillCustomization;
}

interface IRulePluginResource extends INamedPluginResource {
	readonly globs?: readonly string[];
	readonly alwaysApply?: boolean;
}

/** A parsed rule (instruction) paired with its protocol-level child customization. */
export interface IParsedRule extends IRulePluginResource {
	readonly customization: RuleCustomization;
}

/** The result of parsing a single plugin directory. */
export interface IParsedPlugin {
	readonly format: PluginFormat;
	readonly hooks: readonly IParsedHookGroup[];
	readonly mcpServers: readonly IMcpServerDefinition[];
	readonly skills: readonly IParsedSkill[];
	readonly agents: readonly IParsedAgent[];
	readonly instructions: readonly IParsedRule[];
	readonly prompts?: readonly PromptCustomization[];
}

// ---------------------------------------------------------------------------
// Plugin format detection
// ---------------------------------------------------------------------------

export const enum PluginFormat {
	Copilot,
	Claude,
	OpenPlugin,
	AgentPlugin,
}

/** A plugin-root token and its matching subprocess environment variable. */
export interface IPluginRootInterpolation {
	readonly token: string;
	readonly envVar: string;
}

export interface IPluginFormatConfig {
	readonly format: PluginFormat;
	readonly manifestPath: string;
	readonly hookConfigPath: string;
	readonly componentPaths?: Readonly<Partial<Record<PluginComponent, string | false>>>;
	readonly manifestExtensionNamespace?: string;
	readonly requiresManifest?: boolean;
	readonly pluginRootTokens: readonly string[];
	readonly pluginRootEnvVars: readonly string[];
	/** The canonical plugin-root variable exposed to hook commands. */
	readonly hookPluginRoot?: IPluginRootInterpolation;
	/**
	 * Parses hooks from a JSON object using the format's conventions.
	 * @param targetOs The operating system the plugin's files are on, when it can differ from the one VS Code runs on.
	 */
	parseHooks(hookUri: URI, json: unknown, pluginUri: URI, workspaceRoot: URI | undefined, userHome: URI, targetOs?: OperatingSystem): IParsedHookGroup[];
}

export type PluginComponent = 'commands' | 'skills' | 'agents' | 'rules' | 'hooks' | 'mcpServers' | 'automations';

const PLUGIN_ROOT: IPluginRootInterpolation = { token: '${PLUGIN_ROOT}', envVar: 'PLUGIN_ROOT' };
const CLAUDE_PLUGIN_ROOT: IPluginRootInterpolation = { token: '${CLAUDE_PLUGIN_ROOT}', envVar: 'CLAUDE_PLUGIN_ROOT' };
const LEGACY_PLUGIN_ROOTS = [PLUGIN_ROOT, CLAUDE_PLUGIN_ROOT];
const LEGACY_PLUGIN_ROOT_TOKENS = LEGACY_PLUGIN_ROOTS.map(root => root.token);
const LEGACY_PLUGIN_ROOT_ENV_VARS = LEGACY_PLUGIN_ROOTS.map(root => root.envVar);

const COPILOT_FORMAT: IPluginFormatConfig = {
	format: PluginFormat.Copilot,
	manifestPath: 'plugin.json',
	hookConfigPath: 'hooks.json',
	pluginRootTokens: LEGACY_PLUGIN_ROOT_TOKENS,
	pluginRootEnvVars: LEGACY_PLUGIN_ROOT_ENV_VARS,
	hookPluginRoot: PLUGIN_ROOT,
	parseHooks(hookUri, json, pluginUri, workspaceRoot, userHome, targetOs) {
		return interpolateHookPluginRoot(hookUri, json, pluginUri, workspaceRoot, userHome, PLUGIN_ROOT, targetOs);
	},
};

const GITHUB_COPILOT_FORMAT: IPluginFormatConfig = {
	...COPILOT_FORMAT,
	manifestPath: '.github/plugin/plugin.json',
};

const CLAUDE_FORMAT: IPluginFormatConfig = {
	format: PluginFormat.Claude,
	manifestPath: '.claude-plugin/plugin.json',
	hookConfigPath: 'hooks/hooks.json',
	pluginRootTokens: LEGACY_PLUGIN_ROOT_TOKENS,
	pluginRootEnvVars: LEGACY_PLUGIN_ROOT_ENV_VARS,
	hookPluginRoot: CLAUDE_PLUGIN_ROOT,
	parseHooks(hookUri, json, pluginUri, workspaceRoot, userHome, targetOs) {
		return interpolateHookPluginRoot(hookUri, json, pluginUri, workspaceRoot, userHome, CLAUDE_PLUGIN_ROOT, targetOs);
	},
};

const OPEN_PLUGIN_FORMAT: IPluginFormatConfig = {
	format: PluginFormat.OpenPlugin,
	manifestPath: '.plugin/plugin.json',
	hookConfigPath: 'hooks/hooks.json',
	pluginRootTokens: LEGACY_PLUGIN_ROOT_TOKENS,
	pluginRootEnvVars: LEGACY_PLUGIN_ROOT_ENV_VARS,
	hookPluginRoot: PLUGIN_ROOT,
	parseHooks(hookUri, json, pluginUri, workspaceRoot, userHome, targetOs) {
		return interpolateHookPluginRoot(hookUri, json, pluginUri, workspaceRoot, userHome, PLUGIN_ROOT, targetOs);
	},
};

const AGENT_PLUGIN_COPILOT_EXTENSION_NAMESPACE = 'com.github.copilot';

const AGENT_PLUGIN_FORMAT: IPluginFormatConfig = {
	format: PluginFormat.AgentPlugin,
	manifestPath: 'plugin.json',
	hookConfigPath: `${AGENT_PLUGIN_COPILOT_EXTENSION_NAMESPACE}/hooks/hooks.json`,
	componentPaths: {
		commands: `${AGENT_PLUGIN_COPILOT_EXTENSION_NAMESPACE}/commands`,
		skills: 'skills',
		agents: `${AGENT_PLUGIN_COPILOT_EXTENSION_NAMESPACE}/agents`,
		rules: `${AGENT_PLUGIN_COPILOT_EXTENSION_NAMESPACE}/rules`,
		hooks: `${AGENT_PLUGIN_COPILOT_EXTENSION_NAMESPACE}/hooks/hooks.json`,
		mcpServers: 'mcp.json',
		automations: 'automations',
	},
	manifestExtensionNamespace: AGENT_PLUGIN_COPILOT_EXTENSION_NAMESPACE,
	requiresManifest: true,
	pluginRootTokens: [],
	pluginRootEnvVars: [],
	hookPluginRoot: PLUGIN_ROOT,
	parseHooks(hookUri, json, pluginUri, workspaceRoot, userHome, targetOs) {
		return interpolateHookPluginRoot(hookUri, json, pluginUri, workspaceRoot, userHome, PLUGIN_ROOT, targetOs);
	},
};

const PLUGIN_FORMAT_CONFIGS: Readonly<Record<PluginFormat, IPluginFormatConfig>> = {
	[PluginFormat.Copilot]: COPILOT_FORMAT,
	[PluginFormat.Claude]: CLAUDE_FORMAT,
	[PluginFormat.OpenPlugin]: OPEN_PLUGIN_FORMAT,
	[PluginFormat.AgentPlugin]: AGENT_PLUGIN_FORMAT,
};

export const PLUGIN_MANIFEST_PATHS: readonly string[] = Object.freeze([
	...new Set([GITHUB_COPILOT_FORMAT, ...Object.values(PLUGIN_FORMAT_CONFIGS)].map(format => format.manifestPath)),
].sort((first, second) => second.length - first.length));

export function normalizePluginPath(path: string | undefined): string {
	return path?.replace(/^\/+|\/+$/g, '') ?? '';
}

async function detectManifestPluginFormat(pluginUri: URI, fileService: IFileService): Promise<IPluginFormatConfig | undefined> {
	if (await readAgentPluginManifest(pluginUri, fileService)) {
		return AGENT_PLUGIN_FORMAT;
	}
	if (await pathExists(joinPath(pluginUri, '.plugin', 'plugin.json'), fileService)) {
		return OPEN_PLUGIN_FORMAT;
	}
	if (await pathExists(joinPath(pluginUri, '.claude-plugin', 'plugin.json'), fileService)) {
		return CLAUDE_FORMAT;
	}
	if (await pathExists(joinPath(pluginUri, 'plugin.json'), fileService)) {
		return COPILOT_FORMAT;
	}
	if (await pathExists(joinPath(pluginUri, '.github', 'plugin', 'plugin.json'), fileService)) {
		return GITHUB_COPILOT_FORMAT;
	}
	return undefined;
}

export async function hasPluginManifest(pluginUri: URI, fileService: IFileService): Promise<boolean> {
	return await detectManifestPluginFormat(pluginUri, fileService) !== undefined;
}

export async function detectPluginFormat(pluginUri: URI, fileService: IFileService): Promise<IPluginFormatConfig> {
	const manifestFormat = await detectManifestPluginFormat(pluginUri, fileService);
	if (manifestFormat && manifestFormat.format !== PluginFormat.Copilot) {
		return manifestFormat;
	}
	const isInClaudeDirectory = pluginUri.path.split('/').includes('.claude');
	if (isInClaudeDirectory) {
		return CLAUDE_FORMAT;
	}

	return manifestFormat ?? COPILOT_FORMAT;
}

export async function readPluginManifest(pluginUri: URI, format: IPluginFormatConfig, fileService: IFileService): Promise<Record<string, unknown> | undefined> {
	if (format.format === PluginFormat.AgentPlugin) {
		const manifest = await readAgentPluginManifest(pluginUri, fileService);
		return manifest ? { ...manifest } : undefined;
	}
	const json = await readJsonFile(joinPath(pluginUri, format.manifestPath), fileService);
	return json && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : undefined;
}

export function getPluginManifestComponent(format: IPluginFormatConfig, component: PluginComponent, manifest: Record<string, unknown> | undefined): unknown {
	if (format.manifestExtensionNamespace) {
		const extensions = manifest?.['extensions'];
		if (!extensions || typeof extensions !== 'object' || Array.isArray(extensions)) {
			return undefined;
		}
		const extension = (extensions as Record<string, unknown>)[format.manifestExtensionNamespace];
		return extension && typeof extension === 'object' && !Array.isArray(extension)
			? (extension as Record<string, unknown>)[component]
			: undefined;
	}
	return format.componentPaths && Object.hasOwn(format.componentPaths, component) ? undefined : manifest?.[component];
}

export function resolvePluginComponentDirs(
	pluginUri: URI,
	format: IPluginFormatConfig,
	component: PluginComponent,
	fallbackPath: string,
	manifestSection: unknown,
	boundaryUri?: URI,
): readonly URI[] {
	const componentPath = format.componentPaths?.[component];
	if (format.componentPaths && Object.hasOwn(format.componentPaths, component)) {
		if (typeof componentPath !== 'string') {
			return [];
		}
		if (!format.manifestExtensionNamespace) {
			return resolveComponentDirs(pluginUri, componentPath, emptyComponentPathConfig, boundaryUri);
		}

		const config = parseComponentPathConfig(manifestSection);
		const defaultDirs = config.exclusive
			? []
			: resolveComponentDirs(pluginUri, componentPath, emptyComponentPathConfig, boundaryUri);
		const extensionRoot = joinPath(pluginUri, format.manifestExtensionNamespace);
		const configuredDirs = resolveComponentDirs(extensionRoot, '', { paths: config.paths, exclusive: true }, extensionRoot);
		return [...defaultDirs, ...configuredDirs];
	}
	return resolveComponentDirs(
		pluginUri,
		fallbackPath,
		parseComponentPathConfig(manifestSection),
		boundaryUri,
	);
}

// ---------------------------------------------------------------------------
// Child customization helpers
// ---------------------------------------------------------------------------

/**
 * Mints a child-customization id from a source uri plus an optional opaque
 * disambiguator. Used when multiple customizations are declared inline in
 * a single file (e.g. two MCP servers in one `.mcp.json`, or two hook
 * lifecycle groups in one hook file).
 *
 * Percent-encodes any pre-existing `#` in the URI before appending the
 * disambiguating fragment so the resulting id can never collide with a
 * URI that happens to already contain a matching fragment.
 */
function buildChildId(uri: URI, disambiguator?: string): string {
	const base = customizationId(uri.toString());
	if (!disambiguator) {
		return base;
	}
	return `${base.replace(/#/g, '%23')}#${disambiguator}`;
}

function makeAgentCustomization(resource: IAgentPluginResource): AgentCustomization {
	const uri = resource.uri.toString();
	return {
		type: CustomizationType.Agent,
		id: buildChildId(resource.uri),
		uri,
		name: resource.name,
		...(resource.description ? { description: resource.description } : {}),
		...(resource.model ? { model: resource.model } : {}),
		...(resource.models || resource.reasoningEffort || resource.modelPolicy || resource.argumentHint || resource.welcomeMessage || resource.assistedApprovalInstructions ? { _meta: toAgentCustomizationMeta({ 'vscode.models': resource.models, 'vscode.reasoningEffort': resource.reasoningEffort, 'vscode.modelPolicy': resource.modelPolicy, 'vscode.argumentHint': resource.argumentHint, 'vscode.welcomeMessage': resource.welcomeMessage, 'vscode.assistedApprovalInstructions': resource.assistedApprovalInstructions }) } : {}),
		...(resource.tools?.length ? { tools: [...resource.tools] } : {}),
		...(resource.disableModelInvocation ? { disableModelInvocation: true } : {}),
		...(resource.disableUserInvocation ? { disableUserInvocation: true } : {}),
	};
}

function makeSkillCustomization(resource: ISkillPluginResource): SkillCustomization {
	const uri = resource.uri.toString();
	const meta = withSkillArgumentHintMeta(undefined, resource.argumentHint);
	return {
		type: CustomizationType.Skill,
		id: buildChildId(resource.uri),
		uri,
		name: resource.name,
		...(resource.description ? { description: resource.description } : {}),
		...(resource.disableModelInvocation ? { disableModelInvocation: true } : {}),
		...(resource.disableUserInvocation ? { disableUserInvocation: true } : {}),
		...(meta ? { _meta: meta } : {}),
	};
}

function makeRuleCustomization(resource: IRulePluginResource): RuleCustomization {
	const uri = resource.uri.toString();
	return {
		type: CustomizationType.Rule,
		id: buildChildId(resource.uri),
		uri,
		name: resource.name,
		...(resource.description ? { description: resource.description } : {}),
		...(resource.globs !== undefined ? { globs: [...resource.globs] } : {}),
		...(resource.alwaysApply !== undefined ? { alwaysApply: resource.alwaysApply } : {}),
	};
}

function makeHookCustomization(hookUri: URI): HookCustomization {
	return {
		type: CustomizationType.Hook,
		id: buildChildId(hookUri),
		uri: hookUri.toString(),
		name: basename(hookUri),
	};
}

/**
 * Builds the protocol {@link McpServerCustomization} for an MCP server
 * declared at `definitionUri` (the manifest / settings / `.mcp.json` file
 * the server is defined in). The id is disambiguated by server `name` so
 * multiple servers declared in one file get distinct ids, and the entry
 * carries {@link DEFAULT_MCP_APP} so MCP App support is advertised
 * consistently with every other MCP customization.
 *
 * The seed state is {@link McpServerStatus.Stopped}: a declared-but-not-yet
 * connected server has not been started by any SDK, so it must not claim to
 * be {@link McpServerStatus.Starting}. The live state is enriched from the
 * SDK's reported status once a session materializes.
 */
export function makeMcpServerCustomization(definitionUri: URI, name: string): McpServerCustomization {
	return {
		type: CustomizationType.McpServer,
		id: buildChildId(definitionUri, `mcp=${encodeURIComponent(name)}`),
		uri: definitionUri.toString(),
		name,
		state: { kind: McpServerStatus.Stopped },
		mcpApp: DEFAULT_MCP_APP,
	};
}

// ---------------------------------------------------------------------------
// Component path config
// ---------------------------------------------------------------------------

export interface IComponentPathConfig {
	readonly paths: readonly string[];
	readonly exclusive: boolean;
}

const emptyComponentPathConfig: IComponentPathConfig = { paths: [], exclusive: false };

/**
 * Parses a manifest component path field into a normalized config.
 * Supports `undefined`, `string`, `string[]`, and `{ paths: string[], exclusive?: boolean }`.
 */
export function parseComponentPathConfig(raw: unknown): IComponentPathConfig {
	if (raw === undefined || raw === null) {
		return emptyComponentPathConfig;
	}

	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		return trimmed ? { paths: [trimmed], exclusive: false } : emptyComponentPathConfig;
	}

	if (Array.isArray(raw)) {
		const paths = raw
			.filter(v => typeof v === 'string')
			.map(v => v.trim())
			.filter(v => v.length > 0);
		return { paths, exclusive: false };
	}

	if (typeof raw === 'object') {
		const obj = raw as Record<string, unknown>;
		if (Array.isArray(obj['paths'])) {
			const paths = (obj['paths'] as unknown[])
				.filter(v => typeof v === 'string')
				.map(v => v.trim())
				.filter(v => v.length > 0);
			const exclusive = obj['exclusive'] === true;
			return { paths, exclusive };
		}
	}

	return emptyComponentPathConfig;
}

/**
 * Resolves the directories to scan for a given component type, combining
 * the default directory with any custom paths from the manifest config.
 * Paths that resolve outside the boundary are silently ignored.
 * @param boundaryUri The outermost directory that resolved paths must stay within. Defaults to {@link pluginUri}.
 */
export function resolveComponentDirs(pluginUri: URI, defaultDir: string, config: IComponentPathConfig, boundaryUri?: URI): readonly URI[] {
	const boundary = (boundaryUri && isEqualOrParent(pluginUri, boundaryUri)) ? boundaryUri : pluginUri;
	const dirs: URI[] = [];
	if (!config.exclusive) {
		dirs.push(joinPath(pluginUri, defaultDir));
	}
	for (const p of config.paths) {
		const resolved = normalizePath(joinPath(pluginUri, p));
		if (isEqualOrParent(resolved, boundary)) {
			dirs.push(resolved);
		}
	}
	return dirs;
}

// ---------------------------------------------------------------------------
// MCP server helpers
// ---------------------------------------------------------------------------

/**
 * Extracts the MCP server map from a raw JSON value. Accepts both the
 * wrapped format `{ mcpServers: { … } }` and the flat format.
 */
export function resolveMcpServersMap(raw: unknown): Record<string, unknown> | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return undefined;
	}
	const obj = raw as Record<string, unknown>;
	return Object.hasOwn(obj, 'mcpServers')
		? (obj.mcpServers as Record<string, unknown>)
		: obj;
}

/**
 * Normalizes a raw JSON value into a typed MCP server configuration.
 */
export function normalizeMcpServerConfiguration(rawConfig: unknown): IMcpServerConfiguration | undefined {
	if (!rawConfig || typeof rawConfig !== 'object') {
		return undefined;
	}

	const candidate = rawConfig as Record<string, unknown>;
	const type = typeof candidate['type'] === 'string' ? candidate['type'] : undefined;
	const transport = candidate['transport'] === 'sse' || candidate['transport'] === 'http' ? candidate['transport'] : undefined;

	const command = typeof candidate['command'] === 'string' ? candidate['command'] : undefined;
	const url = typeof candidate['url'] === 'string' ? candidate['url'] : undefined;
	const args = Array.isArray(candidate['args']) ? candidate['args'].filter((value): value is string => typeof value === 'string') : undefined;
	const env = candidate['env'] && typeof candidate['env'] === 'object'
		? Object.fromEntries(Object.entries(candidate['env'] as Record<string, unknown>)
			.filter(([, value]) => typeof value === 'string' || typeof value === 'number' || value === null)
			.map(([key, value]) => [key, value as string | number | null]))
		: undefined;
	const envFile = typeof candidate['envFile'] === 'string' ? candidate['envFile'] : undefined;
	const cwd = typeof candidate['cwd'] === 'string' ? candidate['cwd'] : undefined;
	const headers = candidate['headers'] && typeof candidate['headers'] === 'object'
		? Object.fromEntries(Object.entries(candidate['headers'] as Record<string, unknown>)
			.filter(([, value]) => typeof value === 'string')
			.map(([key, value]) => [key, value as string]))
		: undefined;
	const rawOAuth = candidate['oauth'] && typeof candidate['oauth'] === 'object' ? candidate['oauth'] as Record<string, unknown> : undefined;
	const oauthClientId = (typeof rawOAuth?.['clientId'] === 'string' ? rawOAuth['clientId'] : undefined)
		?? (typeof candidate['oauthClientId'] === 'string' ? candidate['oauthClientId'] : undefined);
	const oauth = oauthClientId ? { clientId: oauthClientId } : undefined;
	const dev = candidate['dev'] && typeof candidate['dev'] === 'object' ? candidate['dev'] as IMcpStdioServerConfiguration['dev'] : undefined;

	if (type === 'ws') {
		return undefined;
	}

	if (type === McpServerType.LOCAL || (!type && command)) {
		if (!command) {
			return undefined;
		}
		return { type: McpServerType.LOCAL, command, args, env, envFile, cwd, dev };
	}

	if (type === McpServerType.REMOTE || type === 'streamable-http' || type === 'sse' || (!type && url)) {
		if (!url) {
			return undefined;
		}
		return { type: McpServerType.REMOTE, ...(type === 'sse' || transport === 'sse' ? { transport: 'sse' as const } : {}), url, headers, ...(oauth ? { oauth } : {}), dev };
	}

	return undefined;
}

const posixShellSafePath = /^[a-zA-Z0-9_./:-]+$/;
const powerShellSafePath = /^[a-zA-Z0-9_./\\:-]+$/;

/**
 * Replaces a plugin-root token in a shell command string with the
 * given fsPath, shell-quoting if the path contains special characters.
 */
export function shellQuotePluginRootInCommand(command: string, fsPath: string, token: string, shell: 'posix' | 'powershell' = 'posix') {
	if (!command.includes(token)) {
		return command;
	}

	const safePath = shell === 'powershell' ? powerShellSafePath : posixShellSafePath;
	if (safePath.test(fsPath)) {
		return command.replaceAll(token, fsPath);
	}

	const escapedToken = escapeRegExpCharacters(token);
	const pattern = new RegExp(
		`(["']?)` + escapedToken + `([\\w./\\\\~:-]*)\\1`,
		'g',
	);

	return command.replace(pattern, (_match, _leadingQuote: string, suffix: string) => {
		const fullPath = fsPath + suffix;
		if (shell === 'powershell') {
			return `'${fullPath.replace(/'/g, '\'\'')}'`;
		}
		return `'${fullPath.replace(/'/g, `'\\''`)}'`;
	});
}

function isWindowsTarget(targetOs: OperatingSystem | undefined): boolean {
	return targetOs === undefined ? isWindows : targetOs === OperatingSystem.Windows;
}

/**
 * Returns the path of a plugin resource as the operating system the plugin is on writes it.
 * `URI.fsPath` uses the separators of the operating system VS Code runs on, which is wrong
 * for a plugin on a remote with a different one, such as WSL opened from Windows.
 */
function toTargetFsPath(uri: URI, targetOs: OperatingSystem | undefined): string {
	const targetIsWindows = isWindowsTarget(targetOs);
	if (targetIsWindows === isWindows) {
		return uri.fsPath;
	}
	return targetIsWindows ? uri.fsPath.replace(/\//g, '\\') : uri.path;
}

/**
 * Applies the plugin-root convention for a plugin hook command.
 */
export function interpolateHookCommandPluginRoot(hook: Record<string, unknown>, pluginUri: URI, format: PluginFormat, targetOs?: OperatingSystem): Record<string, unknown> {
	const root = PLUGIN_FORMAT_CONFIGS[format].hookPluginRoot;
	return root ? interpolateHookCommandRoot(hook, pluginUri, root, targetOs) : hook;
}

function interpolateHookCommandRoot(hook: Record<string, unknown>, pluginUri: URI, root: IPluginRootInterpolation, targetOs: OperatingSystem | undefined): Record<string, unknown> {
	const fsPath = toTargetFsPath(pluginUri, targetOs);
	const result = cloneAndChange(hook, value => typeof value === 'string' ? value.replaceAll(root.token, fsPath) : undefined) as Record<string, unknown>;
	for (const field of ['command', 'windows', 'linux', 'osx', 'bash', 'powershell'] as const) {
		if (typeof hook[field] === 'string') {
			const shell = field === 'windows' || field === 'powershell' || (field === 'command' && isWindowsTarget(targetOs)) ? 'powershell' : 'posix';
			result[field] = shellQuotePluginRootInCommand(hook[field], fsPath, root.token, shell);
		}
	}
	result.env = {
		...(result.env && typeof result.env === 'object' && !Array.isArray(result.env) ? result.env : {}),
		[root.envVar]: fsPath,
	};
	return result;
}

/**
 * Replaces plugin-root token references in MCP server definition string fields
 * with the plugin root filesystem path.
 */
export function interpolateMcpPluginRoot(
	def: IMcpServerDefinition,
	fsPath: string,
	tokens: readonly string[],
	envVars: readonly string[],
): IMcpServerDefinition {
	const replace = (s: string) => tokens.reduce((result, token) => result.replaceAll(token, fsPath), s);

	const config = def.configuration;
	let interpolated: IMcpServerConfiguration;

	if (config.type === McpServerType.LOCAL) {
		const local: Mutable<IMcpStdioServerConfiguration> = { ...config };
		local.command = replace(local.command);
		if (local.args) {
			local.args = local.args.map(replace);
		}
		if (local.cwd) {
			local.cwd = replace(local.cwd);
		}
		local.env = { ...local.env };
		for (const [k, v] of Object.entries(local.env)) {
			if (typeof v === 'string') {
				local.env[k] = replace(v);
			}
		}
		for (const envVar of envVars) {
			local.env[envVar] = fsPath;
		}
		if (local.envFile) {
			local.envFile = replace(local.envFile);
		}
		interpolated = local;
	} else {
		const remote: Mutable<IMcpRemoteServerConfiguration> = { ...config };
		remote.url = replace(remote.url);
		if (remote.headers) {
			remote.headers = Object.fromEntries(
				Object.entries(remote.headers).map(([k, v]) => [k, replace(v)])
			);
		}
		interpolated = remote;
	}

	return { ...def, configuration: interpolated };
}

/**
 * Applies Agent Plugins v1 MCP path semantics, which intentionally differ from legacy plugin interpolation.
 * Only stdio args, env values, and cwd expand `PLUGIN_ROOT`; `./` commands resolve against the plugin root and remote fields remain literal.
 */
function interpolateAgentPluginMcpRoot(def: IMcpServerDefinition, pluginRoot: URI, targetOs: OperatingSystem | undefined): IMcpServerDefinition | undefined {
	const config = def.configuration;
	if (config.type !== McpServerType.LOCAL) {
		return def;
	}

	const pluginFsPath = toTargetFsPath(pluginRoot, targetOs);
	const replace = (value: string) => value.replaceAll(PLUGIN_ROOT.token, pluginFsPath);
	const local: Mutable<IMcpStdioServerConfiguration> = { ...config };
	if (local.command.startsWith('./')) {
		const commandUri = normalizePath(joinPath(pluginRoot, local.command));
		if (!isEqualOrParent(commandUri, pluginRoot)) {
			return undefined;
		}
		local.command = toTargetFsPath(commandUri, targetOs);
	}
	if (local.args) {
		local.args = local.args.map(replace);
	}
	if (local.cwd) {
		local.cwd = replace(local.cwd);
	}
	local.env = { ...local.env };
	for (const [key, value] of Object.entries(local.env)) {
		if (typeof value === 'string') {
			local.env[key] = replace(value);
		}
	}
	local.env[PLUGIN_ROOT.envVar] = pluginFsPath;

	return { ...def, configuration: local };
}

/**
 * Regex matching bare `${VAR_NAME}` references (uppercase only) that are NOT
 * using VS Code's `${env:VAR}` colon-delimited syntax.
 */
const BARE_ENV_VAR_RE = /\$\{(?![A-Za-z]+:)([A-Z_][A-Z0-9_]*)\}/g;

/**
 * Converts bare `${VAR}` environment-variable references to VS Code `${env:VAR}` syntax.
 */
export function convertBareEnvVarsToVsCodeSyntax(
	def: IMcpServerDefinition,
): IMcpServerDefinition {
	return cloneAndChange(def, (value) => {
		if (URI.isUri(value)) {
			return value;
		}
		if (typeof value === 'string') {
			const replaced = value.replace(BARE_ENV_VAR_RE, '${env:$1}');
			return replaced !== value ? replaced : undefined;
		}
		return undefined;
	});
}

// ---------------------------------------------------------------------------
// Hook parsing helpers
// ---------------------------------------------------------------------------

/**
 * Maps known hook type identifiers from all formats (VS Code PascalCase,
 * Copilot CLI camelCase, Claude PascalCase) to canonical identifiers.
 */
const HOOK_TYPE_MAP: Record<string, string> = {
	// PascalCase (VS Code / Claude)
	'SessionStart': 'SessionStart',
	'SessionEnd': 'SessionEnd',
	'UserPromptSubmit': 'UserPromptSubmit',
	'UserPromptTransformed': 'UserPromptTransformed',
	'PreToolUse': 'PreToolUse',
	'PostToolUse': 'PostToolUse',
	'PreCompact': 'PreCompact',
	'SubagentStart': 'SubagentStart',
	'SubagentStop': 'SubagentStop',
	'Stop': 'Stop',
	'ErrorOccurred': 'ErrorOccurred',
	// camelCase (GitHub Copilot CLI)
	'sessionStart': 'SessionStart',
	'sessionEnd': 'SessionEnd',
	'userPromptSubmitted': 'UserPromptSubmit',
	'userPromptTransformed': 'UserPromptTransformed',
	'preToolUse': 'PreToolUse',
	'postToolUse': 'PostToolUse',
	'preCompact': 'PreCompact',
	'subagentStart': 'SubagentStart',
	'agentStop': 'Stop',
	'subagentStop': 'SubagentStop',
	'errorOccurred': 'ErrorOccurred',
};

/**
 * Normalizes a raw hook command object, validating structure and mapping
 * legacy `bash`/`powershell` fields to platform-specific overrides.
 */
function normalizeHookCommand(raw: Record<string, unknown>): IParsedHookCommand | undefined {
	// Allow omitted type (Claude compatibility) — treat as 'command'
	if (raw.type !== undefined && raw.type !== 'command') {
		return undefined;
	}

	const hasCommand = typeof raw.command === 'string' && raw.command.length > 0;
	const hasBash = typeof raw.bash === 'string' && (raw.bash as string).length > 0;
	const hasPowerShell = typeof raw.powershell === 'string' && (raw.powershell as string).length > 0;
	const hasWindows = typeof raw.windows === 'string' && (raw.windows as string).length > 0;
	const hasLinux = typeof raw.linux === 'string' && (raw.linux as string).length > 0;
	const hasOsx = typeof raw.osx === 'string' && (raw.osx as string).length > 0;

	if (!hasCommand && !hasBash && !hasPowerShell && !hasWindows && !hasLinux && !hasOsx) {
		return undefined;
	}

	const windows = hasWindows ? raw.windows as string : (hasPowerShell ? raw.powershell as string : undefined);
	const linux = hasLinux ? raw.linux as string : (hasBash ? raw.bash as string : undefined);
	const osx = hasOsx ? raw.osx as string : (hasBash ? raw.bash as string : undefined);

	const timeout = typeof raw.timeout === 'number'
		? raw.timeout
		: (typeof raw.timeoutSec === 'number' ? raw.timeoutSec : undefined);

	return {
		...(hasCommand && { command: raw.command as string }),
		...(windows && { windows }),
		...(linux && { linux }),
		...(osx && { osx }),
		...(typeof raw.env === 'object' && raw.env !== null && { env: raw.env as Record<string, string> }),
		...(timeout !== undefined && { timeout }),
	};
}

/**
 * Resolves a raw hook command JSON object into a {@link IParsedHookCommand},
 * normalizing fields and resolving the working directory.
 */
function resolveHookCommand(raw: Record<string, unknown>, workspaceRoot: URI | undefined, userHome: URI): IParsedHookCommand | undefined {
	const normalized = normalizeHookCommand(raw);
	if (!normalized) {
		return undefined;
	}

	let cwdUri: URI | undefined;
	const rawCwd = typeof raw.cwd === 'string' ? raw.cwd : undefined;
	if (rawCwd) {
		if (rawCwd.startsWith('~/')) {
			cwdUri = URI.joinPath(userHome, rawCwd.substring(2));
		} else if (isAbsolute(rawCwd)) {
			cwdUri = URI.file(rawCwd);
		} else if (workspaceRoot) {
			cwdUri = joinPath(workspaceRoot, rawCwd);
		}
	} else {
		cwdUri = workspaceRoot;
	}

	return { ...normalized, cwd: cwdUri };
}

/**
 * Extracts hook commands from an item that may be a direct command object
 * or a nested structure with a `matcher` (Claude format).
 */
function extractHookCommands(item: unknown, workspaceRoot: URI | undefined, userHome: URI): IParsedHookCommand[] {
	if (!item || typeof item !== 'object') {
		return [];
	}

	const itemObj = item as Record<string, unknown>;
	const commands: IParsedHookCommand[] = [];

	// Nested hooks with matcher (Claude style): { matcher: "...", hooks: [...] }
	const nestedHooks = itemObj.hooks;
	if (nestedHooks !== undefined && Array.isArray(nestedHooks)) {
		for (const nested of nestedHooks) {
			if (!nested || typeof nested !== 'object') {
				continue;
			}
			const resolved = resolveHookCommand(nested as Record<string, unknown>, workspaceRoot, userHome);
			if (resolved) {
				commands.push(resolved);
			}
		}
	} else {
		const resolved = resolveHookCommand(itemObj, workspaceRoot, userHome);
		if (resolved) {
			commands.push(resolved);
		}
	}

	return commands;
}

/**
 * Parses hooks from a JSON object (any supported format).
 *
 * Handles Claude's `disableAllHooks` short-circuit, the `HOOK_TYPE_MAP`
 * canonicalization, and the nested `{ matcher, hooks: [...] }` command
 * form. Returns one {@link IParsedHookGroup} per recognized lifecycle
 * event; all groups parsed from the same file share a single
 * {@link IParsedHookGroup.customization} (keyed on `hookUri`), so callers
 * that only need the file-level customization can read it off any group.
 */
export function parseHooksJson(
	hookUri: URI,
	json: unknown,
	workspaceRoot: URI | undefined,
	userHome: URI,
): IParsedHookGroup[] {
	if (!json || typeof json !== 'object') {
		return [];
	}

	const root = json as Record<string, unknown>;

	// Claude's disableAllHooks
	if (root.disableAllHooks === true) {
		return [];
	}

	const hooks = root.hooks;
	const hooksObj = hooks && typeof hooks === 'object' && !Array.isArray(hooks)
		? hooks as Record<string, unknown>
		: root;
	const result: IParsedHookGroup[] = [];
	const customization = makeHookCustomization(hookUri);

	for (const originalId of Object.keys(hooksObj)) {
		const canonicalType = HOOK_TYPE_MAP[originalId];
		if (!canonicalType) {
			continue;
		}

		const hookArray = hooksObj[originalId];
		if (!Array.isArray(hookArray)) {
			continue;
		}

		const commands: IParsedHookCommand[] = [];
		for (const item of hookArray) {
			commands.push(...extractHookCommands(item, workspaceRoot, userHome));
		}

		if (commands.length > 0) {
			result.push({ type: canonicalType, commands, uri: hookUri, originalId, customization });
		}
	}

	return result;
}

/**
 * Applies plugin-root token interpolation to hook commands.
 */
export function interpolateHookPluginRoot(
	hookUri: URI,
	json: unknown,
	pluginUri: URI,
	workspaceRoot: URI | undefined,
	userHome: URI,
	root: IPluginRootInterpolation,
	targetOs?: OperatingSystem,
): IParsedHookGroup[] {
	const typedJson = json as { hooks?: Record<string, unknown[]> };

	const mutateHookCommand = (hook: Record<string, unknown>): void => {
		Object.assign(hook, interpolateHookCommandRoot(hook, pluginUri, root, targetOs));
	};

	for (const lifecycle of Object.values(typedJson.hooks ?? {})) {
		if (!Array.isArray(lifecycle)) {
			continue;
		}
		for (const lifecycleEntry of lifecycle) {
			if (!lifecycleEntry || typeof lifecycleEntry !== 'object') {
				continue;
			}
			const entry = lifecycleEntry as { hooks?: Record<string, unknown>[] } & Record<string, unknown>;
			if (Array.isArray(entry.hooks)) {
				for (const hook of entry.hooks) {
					mutateHookCommand(hook);
				}
			} else {
				mutateHookCommand(entry);
			}
		}
	}

	const pluginFsPath = toTargetFsPath(pluginUri, targetOs);
	const replacer = (v: unknown): unknown => {
		return typeof v === 'string'
			? v.replaceAll(root.token, pluginFsPath)
			: undefined;
	};

	return parseHooksJson(hookUri, cloneAndChange(json, replacer), workspaceRoot, userHome);
}

// ---------------------------------------------------------------------------
// Filesystem helpers
// ---------------------------------------------------------------------------

export async function readJsonFile(uri: URI, fileService: IFileService): Promise<unknown | undefined> {
	try {
		const fileContents = await fileService.readFile(uri);
		return parseJSONC(fileContents.value.toString());
	} catch {
		return undefined;
	}
}

export async function pathExists(resource: URI, fileService: IFileService): Promise<boolean> {
	try {
		await fileService.resolve(resource);
		return true;
	} catch {
		return false;
	}
}

// ---------------------------------------------------------------------------
// Component readers
// ---------------------------------------------------------------------------

const COMMAND_FILE_SUFFIX = '.md';
const RULE_FILE_SUFFIX = '.mdc';
const INSTRUCTION_FILE_SUFFIX = '.instructions.md';

export async function readSkills(
	pluginRoot: URI,
	dirs: readonly URI[],
	fileService: IFileService,
	options?: { readonly childDirectoriesOnly?: boolean; readonly containmentRoot?: URI; readonly deduplicateByName?: boolean },
): Promise<readonly ISkillPluginResource[]> {
	const seen = new Set<string>();
	const skills: ISkillPluginResource[] = [];

	const addSkill = async (name: string, skillMd: URI) => {
		if (options?.containmentRoot && !await isResolvedWithin(options.containmentRoot, skillMd, fileService)) {
			return;
		}
		let description: string | undefined;
		let argumentHint: string | undefined;
		let invocationFlags: ReturnType<typeof toSkillInvocationFlags> = {};
		try {
			const parsedInfo = await parseSkillFile(skillMd, fileService);
			description = parsedInfo.description;
			argumentHint = parsedInfo.argumentHint;
			name = parsedInfo.name || name;
			invocationFlags = toSkillInvocationFlags(parsedInfo.userInvocable, parsedInfo.disableModelInvocation);
		} catch {
			// Keep the existing best-effort discovery behavior for malformed skills.
		}
		if (options?.deduplicateByName !== false && seen.has(name)) {
			return;
		}
		seen.add(name);
		skills.push({ uri: skillMd, name, ...(description ? { description } : {}), ...(argumentHint ? { argumentHint } : {}), ...invocationFlags });
	};

	await Promise.all(dirs.map(async dir => {
		if (!options?.childDirectoriesOnly) {
			const skillMd = URI.joinPath(dir, 'SKILL.md');
			if (await pathExists(skillMd, fileService)) {
				await addSkill(basename(dir), skillMd);
				return;
			}
		}

		let stat;
		try {
			stat = await fileService.resolve(dir);
		} catch {
			return;
		}

		if (!stat.isDirectory || !stat.children) {
			return;
		}

		await Promise.all(stat.children.map(async child => {
			const childSkillMd = URI.joinPath(child.resource, 'SKILL.md');
			if (await pathExists(childSkillMd, fileService)) {
				await addSkill(basename(child.resource), childSkillMd);
			}
		}));
	}));

	if (!options?.childDirectoriesOnly && skills.length === 0) {
		const rootSkillMd = URI.joinPath(pluginRoot, 'SKILL.md');
		if (await pathExists(rootSkillMd, fileService)) {
			await addSkill(basename(pluginRoot), rootSkillMd);
		}
	}

	skills.sort((a, b) => a.name.localeCompare(b.name));
	return skills;
}

export async function readPluginSkills(pluginRoot: URI, dirs: readonly URI[], format: IPluginFormatConfig, fileService: IFileService): Promise<readonly ISkillPluginResource[]> {
	return readSkills(pluginRoot, dirs, fileService, format.format === PluginFormat.AgentPlugin
		? { childDirectoriesOnly: true, containmentRoot: pluginRoot }
		: undefined);
}

async function isResolvedWithin(root: URI, resource: URI, fileService: IFileService): Promise<boolean> {
	try {
		const [resolvedRoot, resolvedResource] = await Promise.all([
			fileService.realpath(root),
			fileService.realpath(resource),
		]);
		return isEqualOrParent(resolvedResource ?? normalizePath(resource), resolvedRoot ?? normalizePath(root));
	} catch {
		return false;
	}
}

export async function readMarkdownComponents(
	dirs: readonly URI[],
	fileService: IFileService,
	options?: { readonly containmentRoot?: URI; readonly deduplicateByName?: boolean },
): Promise<readonly INamedPluginResource[]> {
	const seen = new Set<string>();
	const items: INamedPluginResource[] = [];

	const addItem = async (name: string, uri: URI) => {
		if (options?.containmentRoot && !await isResolvedWithin(options.containmentRoot, uri, fileService)) {
			return;
		}
		const key = options?.deduplicateByName === false ? getComparisonKey(uri) : name;
		if (!seen.has(key)) {
			seen.add(key);
			items.push({ uri, name });
		}
	};

	for (const dir of dirs) {
		let stat;
		try {
			stat = await fileService.resolve(dir);
		} catch {
			continue;
		}

		if (stat.isFile && extname(dir).toLowerCase() === COMMAND_FILE_SUFFIX) {
			await addItem(basename(dir).slice(0, -COMMAND_FILE_SUFFIX.length), dir);
			continue;
		}

		if (!stat.isDirectory || !stat.children) {
			continue;
		}

		for (const child of stat.children) {
			if (!child.isFile || extname(child.resource).toLowerCase() !== COMMAND_FILE_SUFFIX) {
				continue;
			}
			await addItem(basename(child.resource).slice(0, -COMMAND_FILE_SUFFIX.length), child.resource);
		}
	}

	items.sort((a, b) => a.name.localeCompare(b.name));
	return items;
}

function getInstructionFileName(resource: URI): string | undefined {
	const fileName = basename(resource);
	const lowerName = fileName.toLowerCase();
	if (lowerName.endsWith(RULE_FILE_SUFFIX)) {
		return fileName.slice(0, -RULE_FILE_SUFFIX.length);
	}
	if (lowerName.endsWith(INSTRUCTION_FILE_SUFFIX)) {
		return fileName.slice(0, -INSTRUCTION_FILE_SUFFIX.length);
	}
	return undefined;
}

/**
 * Reads rule/instruction files from plugin `rules` component directories.
 *
 * Open Plugins rules are conventionally `.mdc` files. We also accept
 * `.instructions.md` for compatibility with VS Code-discovered instructions
 * bundled as synthetic plugins.
 */
export async function readInstructionComponents(
	dirs: readonly URI[],
	fileService: IFileService,
	options?: { readonly containmentRoot?: URI },
): Promise<readonly IRulePluginResource[]> {
	const seen = new Set<string>();
	const items: INamedPluginResource[] = [];

	const addItem = async (name: string, uri: URI) => {
		if (options?.containmentRoot && !await isResolvedWithin(options.containmentRoot, uri, fileService)) {
			return;
		}
		if (!seen.has(name)) {
			seen.add(name);
			items.push({ uri, name });
		}
	};

	for (const dir of dirs) {
		let stat;
		try {
			stat = await fileService.resolve(dir);
		} catch {
			continue;
		}

		if (stat.isFile) {
			const instructionName = getInstructionFileName(dir);
			if (instructionName) {
				await addItem(instructionName, dir);
			}
			continue;
		}

		if (!stat.isDirectory || !stat.children) {
			continue;
		}

		for (const child of stat.children) {
			if (!child.isFile) {
				continue;
			}
			const instructionName = getInstructionFileName(child.resource);
			if (instructionName) {
				await addItem(instructionName, child.resource);
			}
		}
	}

	items.sort((a, b) => a.name.localeCompare(b.name));
	return Promise.all(items.map(async item => {
		const { name, description, globs, alwaysApply } = await parseRuleFile(item.uri, fileService, item.name);
		return { ...item, name, ...(description ? { description } : {}), globs, alwaysApply };
	}));
}

/**
 * Reads `.md` files in agent directories and enriches each entry with
 * the optional `name` / `description` from YAML frontmatter. Falls back
 * to the file-derived name when frontmatter is missing or unreadable.
 */
export async function readAgentComponents(
	dirs: readonly URI[],
	fileService: IFileService,
	options?: { readonly containmentRoot?: URI; readonly deduplicateByName?: boolean },
): Promise<readonly IAgentPluginResource[]> {
	const files = await readMarkdownComponents(dirs, fileService, options);
	if (files.length === 0) {
		return files;
	}
	const enriched = await Promise.all(files.map(async file => {
		try {
			const parsed = await parseAgentFile(file.uri, fileService);
			return {
				uri: file.uri,
				name: parsed.name || file.name,
				...(parsed.description ? { description: parsed.description } : {}),
				...(parsed.model ? { model: parsed.model } : {}),
				...(parsed.models && parsed.models.length > 1 ? { models: parsed.models } : {}),
				...(parsed.reasoningEffort ? { reasoningEffort: parsed.reasoningEffort } : {}),
				...(parsed.modelPolicy ? { modelPolicy: parsed.modelPolicy } : {}),
				...(parsed.assistedApprovalInstructions ? { assistedApprovalInstructions: parsed.assistedApprovalInstructions } : {}),
				...(parsed.argumentHint ? { argumentHint: parsed.argumentHint } : {}),
				...(parsed.welcomeMessage ? { welcomeMessage: parsed.welcomeMessage } : {}),
				...(parsed.tools?.length ? { tools: parsed.tools } : {}),
				...(parsed.disableModelInvocation ? { disableModelInvocation: true } : {}),
				...(parsed.userInvocable === false ? { disableUserInvocation: true } : {}),
			} satisfies IAgentPluginResource;
		} catch {
			return file;
		}
	}));
	// By default, frontmatter name collisions also use first-seen wins.
	const seen = new Set<string>();
	const result: IAgentPluginResource[] = [];
	for (const item of enriched) {
		if (options?.deduplicateByName !== false && seen.has(item.name)) {
			continue;
		}
		seen.add(item.name);
		result.push(item);
	}
	result.sort((a, b) => a.name.localeCompare(b.name));
	return result;
}

export async function parseAgentFile(uri: URI, fileService: IFileService): Promise<{ name: string; description?: string; argumentHint?: string; userInvocable?: boolean; model?: string; models?: readonly string[]; reasoningEffort?: string; modelPolicy?: 'preferred' | 'required'; assistedApprovalInstructions?: string; welcomeMessage?: string; tools?: readonly string[]; disableModelInvocation?: boolean }> {
	// Use regex to strip the trailing `.agent.md` or .md before parsing, so we can fall back to a cleaner name if frontmatter is missing or broken.
	const nameFromFile = basename(uri).replace(/(\.agent)?\.md$/i, '');
	try {
		const content = await fileService.readFile(uri);
		const frontmatter = parseFrontMatter(content.value.toString());
		const name = frontmatter?.getStringValue('name')?.trim() || nameFromFile;
		const description = frontmatter?.getStringValue('description')?.trim();
		const argumentHint = frontmatter?.getStringValue('argument-hint')?.trim() || undefined;
		const userInvocable = frontmatter?.getBooleanValue('user-invocable');
		const models = frontmatter?.getStringArrayValue('model')?.map(value => value.trim()).filter(Boolean);
		const model = models?.[0];
		const reasoningEffort = frontmatter?.getStringValue('reasoning-effort');
		const policy = frontmatter?.getStringValue('model-policy');
		const modelPolicy = policy === 'preferred' || policy === 'required' ? policy : undefined;
		const vscode = frontmatter?.header?.type === 'map' ? frontmatter.header.properties.find(property => property.key.value === 'vscode')?.value : undefined;
		const message = vscode?.type === 'map' ? vscode.properties.find(property => property.key.value === 'welcome-message')?.value : undefined;
		const welcomeMessage = message?.type === 'scalar' && message.value.trim() ? message.value : undefined;
		const tools = frontmatter?.getStringArrayValue('tools')?.map(value => value.trim()).filter(Boolean);
		const infer = frontmatter?.getBooleanValue('infer');
		const disableModelInvocation = resolveAgentDisableModelInvocation(infer, frontmatter?.getBooleanValue('disable-model-invocation'));
		// VS Code-only options live under `vscode:`.
		const vscodeOptions = frontmatter?.header?.type === 'map' ? frontmatter.header.properties.find(p => p.key.value === 'vscode')?.value : undefined;
		const instructionsNode = vscodeOptions?.type === 'map' ? vscodeOptions.properties.find(p => p.key.value === 'assisted-approval-instructions')?.value : undefined;
		const assistedApprovalInstructions = instructionsNode?.type === 'scalar' ? instructionsNode.value.trim() || undefined : undefined;
		return { name, description, ...(argumentHint ? { argumentHint } : {}), userInvocable, model, ...(models && models.length > 1 ? { models } : {}), ...(reasoningEffort ? { reasoningEffort } : {}), ...(modelPolicy ? { modelPolicy } : {}), ...(assistedApprovalInstructions ? { assistedApprovalInstructions } : {}), ...(welcomeMessage ? { welcomeMessage } : {}), tools, disableModelInvocation };
	} catch {
		return { name: nameFromFile };
	}
}

/** Resolves the deprecated `infer` field before its modern replacement, matching workspace-agent parsing. */
export function resolveAgentDisableModelInvocation(infer: boolean | undefined, disableModelInvocation: boolean | undefined, fallback?: boolean): boolean | undefined {
	return infer !== undefined ? !infer : (disableModelInvocation ?? fallback);
}

export async function parseSkillFile(uri: URI, fileService: IFileService): Promise<{ name: string; description?: string; argumentHint?: string; userInvocable?: boolean; disableModelInvocation?: boolean }> {
	try {
		const content = await fileService.readFile(uri);
		const frontmatter = parseFrontMatter(content.value.toString());
		const name = frontmatter?.getStringValue('name')?.trim() || basename(dirname(uri));
		const description = frontmatter?.getStringValue('description')?.trim();
		const argumentHint = frontmatter?.getStringValue('argument-hint')?.trim() || undefined;
		const userInvocable = frontmatter?.getBooleanValue('user-invocable');
		const disableModelInvocation = frontmatter?.getBooleanValue('disable-model-invocation');
		return { name, description, argumentHint, userInvocable, disableModelInvocation };
	} catch {
		return { name: basename(dirname(uri)) };
	}
}

/** Maps SKILL.md invocation metadata onto the restrictive protocol flags. */
export function toSkillInvocationFlags(userInvocable: boolean | undefined, disableModelInvocation: boolean | undefined): { readonly disableUserInvocation?: boolean; readonly disableModelInvocation?: boolean } {
	return {
		...(userInvocable === false ? { disableUserInvocation: true } : {}),
		...(disableModelInvocation === true ? { disableModelInvocation: true } : {}),
	};
}

export async function parseRuleFile(uri: URI, fileService: IFileService, nameFromFile = basename(uri).replace(/(\.instructions)?\.md$/i, '')): Promise<{ name: string; description?: string; globs?: string[]; alwaysApply?: boolean }> {
	try {
		const content = await fileService.readFile(uri);
		const frontmatter = parseFrontMatter(content.value.toString());
		const name = frontmatter?.getStringValue('name')?.trim() || nameFromFile;
		const description = frontmatter?.getStringValue('description')?.trim();
		const globs = frontmatter?.getStringArrayValue('globs') ?? frontmatter?.getStringArrayValue('applyTo') ?? frontmatter?.getStringArrayValue('paths') ?? undefined;
		const alwaysApply = frontmatter?.getBooleanValue('alwaysApply');
		return { name, description, globs, alwaysApply };
	} catch {
		return { name: nameFromFile };
	}
}

async function readHooks(
	pluginUri: URI,
	paths: readonly URI[],
	formatConfig: IPluginFormatConfig,
	fileService: IFileService,
	workspaceRoot: URI | undefined,
	userHome: URI,
): Promise<readonly IParsedHookGroup[]> {
	for (const hookPath of paths) {
		if (formatConfig.format === PluginFormat.AgentPlugin && !await isResolvedWithin(pluginUri, hookPath, fileService)) {
			continue;
		}
		const json = await readJsonFile(hookPath, fileService);
		if (!json) {
			continue;
		}

		return formatConfig.parseHooks(hookPath, json, pluginUri, workspaceRoot, userHome);
	}
	return [];
}

/**
 * Reads the hooks of the plugin at `pluginUri`: those its manifest declares inline, or else those of its hook files.
 */
export async function readPluginHooks(
	pluginUri: URI,
	formatConfig: IPluginFormatConfig,
	manifest: Record<string, unknown> | undefined,
	fileService: IFileService,
	workspaceRoot: URI | undefined,
	userHome: URI,
	boundaryUri?: URI,
): Promise<readonly IParsedHookGroup[]> {
	const hooksSection = getPluginManifestComponent(formatConfig, 'hooks', manifest);
	if (hooksSection && typeof hooksSection === 'object' && !Array.isArray(hooksSection) && !(hasKey(hooksSection, { paths: true }))) {
		const embeddedHooks = formatConfig.parseHooks(joinPath(pluginUri, formatConfig.manifestPath), hooksSection, pluginUri, workspaceRoot, userHome);
		if (embeddedHooks.length > 0) {
			return embeddedHooks;
		}
	}
	const hookDirs = resolvePluginComponentDirs(pluginUri, formatConfig, 'hooks', formatConfig.hookConfigPath, hooksSection, boundaryUri);
	return readHooks(pluginUri, hookDirs, formatConfig, fileService, workspaceRoot, userHome);
}

async function readMcpServers(
	pluginUri: URI,
	paths: readonly URI[],
	formatConfig: IPluginFormatConfig,
	fileService: IFileService,
	targetOs: OperatingSystem | undefined,
): Promise<readonly IMcpServerDefinition[]> {
	const merged = new Map<string, IMcpServerDefinition>();
	for (const mcpPath of paths) {
		if (formatConfig.format === PluginFormat.AgentPlugin && !await isResolvedWithin(pluginUri, mcpPath, fileService)) {
			continue;
		}
		const json = await readJsonFile(mcpPath, fileService);
		for (const def of parseMcpServerDefinitionMap(mcpPath, json, pluginUri, formatConfig, targetOs)) {
			if (!merged.has(def.name)) {
				merged.set(def.name, def);
			}
		}
	}
	return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function readPluginMcpServers(
	pluginUri: URI,
	paths: readonly URI[],
	format: IPluginFormatConfig,
	fileService: IFileService,
	targetOs?: OperatingSystem,
): Promise<readonly IMcpServerDefinition[]> {
	return readMcpServers(pluginUri, paths, format, fileService, targetOs);
}

export function parseMcpServerDefinitionMap(
	definitionURI: URI,
	raw: unknown,
	pluginRoot: URI,
	formatConfig: IPluginFormatConfig,
	targetOs?: OperatingSystem,
): IMcpServerDefinition[] {
	const mcpServers = resolveMcpServersMap(raw);
	if (!mcpServers) {
		return [];
	}

	const pluginFsPath = toTargetFsPath(pluginRoot, targetOs);
	const definitions: IMcpServerDefinition[] = [];
	for (const [name, configValue] of Object.entries(mcpServers)) {
		const configuration = normalizeMcpServerConfiguration(configValue);
		if (!configuration) {
			continue;
		}

		let def: IMcpServerDefinition = {
			name,
			configuration,
			defaultCwd: pluginRoot,
			uri: definitionURI,
			customization: makeMcpServerCustomization(definitionURI, name),
		};
		if (formatConfig.format === PluginFormat.AgentPlugin) {
			const interpolated = interpolateAgentPluginMcpRoot(def, pluginRoot, targetOs);
			if (!interpolated) {
				continue;
			}
			def = interpolated;
		} else {
			def = interpolateMcpPluginRoot(def, pluginFsPath, formatConfig.pluginRootTokens, formatConfig.pluginRootEnvVars);
			def = convertBareEnvVarsToVsCodeSyntax(def);
		}
		definitions.push(def);
	}

	return definitions;
}

// ---------------------------------------------------------------------------
// Top-level parse function
// ---------------------------------------------------------------------------

/**
 * Parses a plugin directory to extract hooks, MCP servers, skills, agents,
 * and instructions.
 * This is the main entry point for the agent host to discover plugin contents.
 */
export async function parsePlugin(
	pluginUri: URI,
	fileService: IFileService,
	workspaceRoot: URI | undefined,
	userHome: URI,
	boundaryUri?: URI,
	options?: { readonly deduplicateAgentsByName?: boolean },
): Promise<IParsedPlugin> {
	const formatConfig = await detectPluginFormat(pluginUri, fileService);

	// Read manifest
	const manifest = await readPluginManifest(pluginUri, formatConfig, fileService);
	if (formatConfig.requiresManifest && !manifest) {
		throw new Error(`Plugin manifest '${joinPath(pluginUri, formatConfig.manifestPath).toString()}' is missing`);
	}

	// Resolve component directories from manifest
	const mcpSection = getPluginManifestComponent(formatConfig, 'mcpServers', manifest);
	const skillsSection = getPluginManifestComponent(formatConfig, 'skills', manifest);
	const agentsSection = getPluginManifestComponent(formatConfig, 'agents', manifest);
	const rulesSection = getPluginManifestComponent(formatConfig, 'rules', manifest);
	const commandsSection = getPluginManifestComponent(formatConfig, 'commands', manifest);
	const mcpDirs = resolvePluginComponentDirs(pluginUri, formatConfig, 'mcpServers', '.mcp.json', mcpSection, boundaryUri);
	const skillDirs = resolvePluginComponentDirs(pluginUri, formatConfig, 'skills', 'skills', skillsSection, boundaryUri);
	const agentDirs = resolvePluginComponentDirs(pluginUri, formatConfig, 'agents', 'agents', agentsSection, boundaryUri);
	const instructionDirs = resolvePluginComponentDirs(pluginUri, formatConfig, 'rules', 'rules', rulesSection, boundaryUri);
	const commandDirs = resolvePluginComponentDirs(pluginUri, formatConfig, 'commands', 'commands', commandsSection, boundaryUri);
	const containment = formatConfig.format === PluginFormat.AgentPlugin ? { containmentRoot: pluginUri } : undefined;

	// Handle embedded MCP servers in manifest
	let embeddedMcp: IMcpServerDefinition[] = [];
	if (mcpSection && typeof mcpSection === 'object' && !Array.isArray(mcpSection) && !(hasKey(mcpSection, { paths: true }))) {
		embeddedMcp = parseMcpServerDefinitionMap(
			joinPath(pluginUri, formatConfig.manifestPath),
			{ mcpServers: mcpSection },
			pluginUri,
			formatConfig,
		);
	}

	const [hooks, mcpServers, skills, agents, instructions, commands] = await Promise.all([
		readPluginHooks(pluginUri, formatConfig, manifest, fileService, workspaceRoot, userHome, boundaryUri),
		embeddedMcp.length > 0
			? Promise.resolve(embeddedMcp)
			: readPluginMcpServers(pluginUri, mcpDirs, formatConfig, fileService),
		readPluginSkills(pluginUri, skillDirs, formatConfig, fileService),
		readAgentComponents(agentDirs, fileService, {
			...containment,
			deduplicateByName: options?.deduplicateAgentsByName,
		}),
		readInstructionComponents(instructionDirs, fileService, containment),
		readMarkdownComponents(commandDirs, fileService, { ...containment, deduplicateByName: false }),
	]);

	const prompts = commands.filter(command => !basename(command.uri).startsWith('.')).map((command): PromptCustomization => {
		const dotInStem = command.name.lastIndexOf('.');
		return {
			type: CustomizationType.Prompt,
			id: buildChildId(command.uri),
			uri: command.uri.toString(),
			name: dotInStem > 0 ? command.name.slice(0, dotInStem) : command.name,
		};
	});
	return {
		format: formatConfig.format,
		hooks,
		mcpServers,
		skills: skills.map(toParsedSkill),
		agents: agents.map(toParsedAgent),
		instructions: instructions.map(toParsedRule),
		...(prompts.length ? { prompts } : {}),
	};
}

/** Pairs an agent {@link IAgentPluginResource} with its protocol-level {@link AgentCustomization}. */
export function toParsedAgent(resource: IAgentPluginResource): IParsedAgent {
	return { ...resource, customization: makeAgentCustomization(resource) };
}

/** Pairs a skill {@link ISkillPluginResource} with its protocol-level {@link SkillCustomization}. */
export function toParsedSkill(resource: ISkillPluginResource): IParsedSkill {
	return { ...resource, customization: makeSkillCustomization(resource) };
}

function toParsedRule(resource: IRulePluginResource): IParsedRule {
	return { ...resource, customization: makeRuleCustomization(resource) };
}

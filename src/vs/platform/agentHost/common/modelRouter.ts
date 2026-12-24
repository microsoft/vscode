/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../base/common/buffer.js';
import { equals } from '../../../base/common/objects.js';
import { joinPath } from '../../../base/common/resources.js';
import { isDefined } from '../../../base/common/types.js';
import type { URI } from '../../../base/common/uri.js';
import { parse, type YamlMapNode, type YamlNode, type YamlParseError, type YamlScalarNode } from '../../../base/common/yaml.js';
import type { IAgentModelInfo } from './agent.js';
import { readAgentModelByokIdentifier } from './agentModelByokMeta.js';
import { ContextSizeConfigKey } from './agentModelConfiguration.js';
import { readAgentModelNoticesMeta } from './agentModelNotices.js';
import { isAgentModelExperimental, isAgentModelFusion, type IAgentModelRouterRoute } from './meta/agentModelMeta.js';
import { readUsageInfoMeta } from './meta/agentUsageMeta.js';
import { defaultAutoModeTier } from './autoModeTiers.js';
import { COPILOT_HYDRA_FUSION_MAX_MODEL_ID, COPILOT_HYDRA_FUSION_MODEL_ID, isCopilotHydraFusionModelId } from './copilotCliConfig.js';
import { ReasoningEffortConfigKey, reasoningEffortLevels } from './reasoningEffort.js';
import { PolicyState } from './state/protocol/channels-root/state.js';
import type { ChatState, ModelSelection } from './state/protocol/state.js';

/*
 * A model router picks the model for each turn of a chat from models the user chose, by asking a
 * decision model which route fits the request. A router is a `<name>.model-router.yaml` file:
 *
 * ```yaml
 * version: 1
 * display-name: Daily Driver
 * description: Haiku by default, Opus for planning.
 * guidance: Prefer the cheapest model that can do the job.
 * routes:
 *   - model: claude-haiku-5.5
 *     when: >
 *       Lookups, explanations and small edits.
 *       Examples: "where is the code for hydrafusion?"
 *   - model: [claude-opus-5.5, claude-opus-5]
 *     when: Planning, design and multi-file implementation.
 *     effort: high
 *     context-size: long
 * ```
 *
 * A `model` can also name a family without a version, such as `opus` or `sol`. It is the newest
 * released model of that family the account can use, so a router keeps up with new models.
 * Experimental models are only used by their exact id.
 *
 * A route can have a `name`, and `guidance` for the chat's main agent: how the user wants that
 * kind of work done, which can name skills and custom agents to use. Routes with a name are told
 * apart by it, so two of them may use the same model. Routing never reads a route's `guidance`;
 * `modelRouterGuidance.ts` does. The router's own `guidance` is for the routing decision.
 *
 * ```yaml
 * routes:
 *   - name: feature
 *     model: claude-opus-5.5
 *     when: Building something new or changing behavior across files.
 *     guidance: Plan first. Have the reviewer agent check the change before you finish.
 *   - name: quick
 *     model: claude-opus-5.5
 *     when: Questions, lookups and small edits.
 *     effort: low
 * ```
 *
 * A chat whose first message no route clearly fits runs on the first route. `fallback` names
 * another route for it, by the route's `name`, or by its `model` when it has no name:
 *
 * ```yaml
 * fallback: quick
 * ```
 *
 * `fallback: copilot-fusion` sends such a chat to Copilot Fusion instead, which then picks the
 * model itself. Copilot Fusion is one of the answers the decision model can give, for a request
 * that no route clearly covers, so a router with one route of its own routes between the two.
 * `copilot-fusion-high` and `copilot-fusion-max` run it at its High and Max levels.
 *
 * Earlier versions wrote example requests as a route's `examples` list. A file that has one is
 * read with them at the end of the route's `when`, which is how the decision model was given them.
 *
 * Only a documented subset of YAML is accepted (block maps and lists, flow lists of values,
 * plain and quoted values, `|` and `>` text, comments), and it is checked strictly, because the
 * shared YAML parser is lenient about malformed input.
 */

/** The runtime flag that turns on `decisions.ask`. */
export const DecisionsApiFeatureFlag = 'DECISIONS_API';

/**
 * Model ids the client selects to route a chat with a router: `model-router:<key>`. The key of a
 * router in the host's folders is its name. A router a client registered has a key of its model
 * source instead, which is no valid name, so the two never share a model id.
 */
export const MODEL_ROUTER_MODEL_ID_PREFIX = 'model-router:';
export const MODEL_ROUTER_FILE_SUFFIXES: readonly string[] = ['.model-router.yaml', '.model-router.yml'];
/** Folder, under `~/.agents` or `~/.copilot`, that holds router files. */
export const MODEL_ROUTER_FOLDER = 'model-routers';

/** The folder that holds a user's routers: `~/.agents/model-routers`. */
export function userModelRouterFolder(userHome: URI): URI {
	return joinPath(userHome, '.agents', MODEL_ROUTER_FOLDER);
}

/**
 * The definition format of a model router that a client registers with an agent host as a
 * model source (see {@link IModelRouterDefinition}). It is private to VS Code and its agent
 * host: the protocol treats it as opaque.
 */
export const MODEL_ROUTER_MODEL_SOURCE_FORMAT = 'code.visualstudio.com/model-router@1';

/**
 * A model router in {@link MODEL_ROUTER_MODEL_SOURCE_FORMAT}: a router file as the client has
 * it, which the agent host reads as it reads a file of its own.
 */
// A type rather than an interface, so it is a registration's `Record<string, unknown>` definition.
export type IModelRouterDefinition = {
	/** The file's name, ending in one of {@link MODEL_ROUTER_FILE_SUFFIXES}. It names the router when the content doesn't. */
	readonly fileName: string;
	readonly content: string;
};
/** What a router file's `fallback` names Copilot Fusion by, at its Standard level. */
export const MODEL_ROUTER_FUSION_FALLBACK = 'copilot-fusion';
/**
 * What a router file's `fallback` names Copilot Fusion by, with the level of the host's Auto model each runs
 * it at, lowest first. No route can have one as its name.
 */
export const modelRouterFusionFallbacks = [
	{ fallback: MODEL_ROUTER_FUSION_FALLBACK, tier: defaultAutoModeTier },
	{ fallback: 'copilot-fusion-high', tier: COPILOT_HYDRA_FUSION_MODEL_ID },
	{ fallback: 'copilot-fusion-max', tier: COPILOT_HYDRA_FUSION_MAX_MODEL_ID },
] as const;
export type ModelRouterFusionFallback = typeof modelRouterFusionFallbacks[number]['fallback'];

export function isModelRouterFusionFallback(value: unknown): value is ModelRouterFusionFallback {
	return modelRouterFusionFallbacks.some(candidate => candidate.fallback === value);
}
/** The model id of the host's Auto model, which is Copilot Fusion when the host presents it as that. */
const AUTO_MODEL_ID = 'auto';
/** When Copilot Fusion is used, in the words the decision model is given a route's `when` in. */
const FUSION_WHEN = 'Requests that none of the other routes clearly covers.';
/** The only file-format version this build reads. */
export const MODEL_ROUTER_VERSION = 1;

/** One route is enough. Nothing is routed then: the router names a model, its settings, and how the work is done on it. */
export const MODEL_ROUTER_MIN_ROUTES = 1;
/** The most options a decision model is asked to choose between: rounded probabilities stay trustworthy up to here. */
export const MODEL_ROUTER_MAX_ROUTES = 10;
export const MODEL_ROUTER_MAX_FILE_BYTES = 32 * 1024;
/** The most router text (guidance and `when`) sent with a decision, as UTF-8 bytes after JSON escaping. */
export const MODEL_ROUTER_MAX_DECISION_TEXT_BYTES = 64 * 1024;
const MAX_DESCRIPTION_CHARS = 1024;
const MAX_DISPLAY_NAME_CHARS = 64;
const NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export type ModelRouterEffortLevel = typeof reasoningEffortLevels[number];
/** `auto` lets the router pick reasoning effort, `off` leaves it alone, and a level always uses that level. */
export type ModelRouterEffort = 'auto' | 'off' | ModelRouterEffortLevel;
/**
 * `first-turn` (the default) routes once and keeps that model; `auto` routes every turn, and moves the chat when a message starts work that fits another route.
 * A router file writes these as `switching: false` and `switching: true`.
 */
export type ModelRouterSwitching = 'auto' | 'first-turn';
/** `long` is a model's larger context window, where it offers one; `default` is its standard one. */
export type ModelRouterContextSize = 'default' | 'long';

export interface IModelRouterRoute {
	/** Model ids in preference order; the first one the user has is used. */
	readonly models: readonly string[];
	/** Which requests the route is for, with any example requests. Empty for a router's only route, which has nothing to be told apart from. */
	readonly when: string;
	/** A fixed effort for this route, overriding the router's unless that is `off`. */
	readonly effort?: ModelRouterEffortLevel;
	/** The context window for this route, overriding the router's. */
	readonly contextSize?: ModelRouterContextSize;
	/** A route with a name is identified by it, one without by its model. */
	readonly name?: string;
	/** How the user wants the work done, given to the main agent of a chat on this route. */
	readonly mainAgentGuidance?: string;
}

export interface IModelRouter {
	readonly name: string;
	/** The name the model picker and the chat show, when the file gives one. */
	readonly displayName?: string;
	readonly description: string;
	readonly effort: ModelRouterEffort;
	/** The context window for routes that set none; without it each model keeps its own default. */
	readonly contextSize?: ModelRouterContextSize;
	readonly switching: ModelRouterSwitching;
	/** Sent with every routing decision; empty when the file has none. */
	readonly guidance: string;
	/**
	 * What a chat runs on when no route clearly fits: the index of the route the file's `fallback` names,
	 * or Copilot Fusion. Without it that is the first route.
	 */
	readonly fallback?: number | ModelRouterFusionFallback;
	readonly routes: readonly IModelRouterRoute[];
}

export const enum ModelRouterDiagnosticSeverity {
	/** The router can't be used. */
	Error = 'error',
	/** The router works, but not entirely as written. */
	Warning = 'warning',
}

export interface IModelRouterDiagnostic {
	readonly severity: ModelRouterDiagnosticSeverity;
	readonly message: string;
	/** Offsets into the file, when the problem has a location. */
	readonly startOffset?: number;
	readonly endOffset?: number;
}

export interface IModelRouterParseResult {
	/** Undefined when any diagnostic is an error. */
	readonly router: IModelRouter | undefined;
	readonly diagnostics: readonly IModelRouterDiagnostic[];
	/** The router's name, when it could be read, even if the file has other errors. */
	readonly name?: string;
}

interface IRange {
	readonly startOffset: number;
	readonly endOffset: number;
}

/** A key of a router file or of one of its routes, as an editor offers it. */
export interface IModelRouterKey {
	readonly name: string;
	/** The values the key takes, when it takes one of a fixed set. */
	readonly values?: readonly string[];
	/** Whether the value is a list, written on the lines below the key. */
	readonly isList?: boolean;
}

const routerEfforts: readonly ModelRouterEffort[] = ['auto', 'off', ...reasoningEffortLevels];
const contextSizes: readonly ModelRouterContextSize[] = ['default', 'long'];
const switchingValues: readonly string[] = ['false', 'true'];
/** How a router file writes `switching`. */
function switchingText(switching: ModelRouterSwitching): string {
	return String(switching === 'auto');
}
/** What a router file's `switching` value says. `auto` and `first-turn` are how earlier versions wrote `true` and `false`. */
function readSwitching(value: string | undefined): ModelRouterSwitching | undefined {
	const enabled = value?.toLowerCase();
	return enabled === 'true' || value === 'auto' ? 'auto' : enabled === 'false' || value === 'first-turn' ? 'first-turn' : undefined;
}

/** The keys at the top of a router file. */
export const modelRouterKeys: readonly IModelRouterKey[] = [
	{ name: 'version', values: [String(MODEL_ROUTER_VERSION)] },
	{ name: 'name' },
	{ name: 'display-name' },
	{ name: 'description' },
	{ name: 'effort', values: routerEfforts },
	{ name: 'context-size', values: contextSizes },
	{ name: 'switching', values: switchingValues },
	{ name: 'guidance' },
	// One of the routes can be named too, which a file's own routes say.
	{ name: 'fallback', values: modelRouterFusionFallbacks.map(candidate => candidate.fallback) },
	{ name: 'routes', isList: true },
];
/** The keys of a route. */
export const modelRouterRouteKeys: readonly IModelRouterKey[] = [
	{ name: 'name' },
	{ name: 'model' },
	{ name: 'when' },
	{ name: 'effort', values: reasoningEffortLevels },
	{ name: 'context-size', values: contextSizes },
	{ name: 'guidance' },
];

const topLevelKeys = new Set(modelRouterKeys.map(key => key.name));
/** Keys the format reserves for later versions; a router using them still loads. */
const reservedTopLevelKeys = new Set(['subagents', 'phases', 'mid-turn']);
const routeKeys = new Set(modelRouterRouteKeys.map(key => key.name));
/** The key earlier versions wrote a route's example requests under, as a list. */
const earlierExamplesKey = 'examples';
/** Keys of the preview format, which wrote named routes as `playbooks` with `roles`. */
const removedTopLevelKeys = new Map([
	['playbooks', 'Write `playbooks` as `routes`: a list where each route has `model` and `when`, and can have a `name` and `guidance`.'],
	['roles', '`roles` are no longer read. To have a custom agent used, name it in a route\'s `guidance`.'],
]);
/** The most guidance a route gives its main agent: it is part of every request of the chat. */
const MAX_ROUTE_GUIDANCE_CHARS = 4000;

/** The router name a file name implies: `daily-driver.model-router.yaml` → `daily-driver`. */
export function modelRouterNameFromFileName(fileName: string): string | undefined {
	const lower = fileName.toLowerCase();
	const suffix = MODEL_ROUTER_FILE_SUFFIXES.find(candidate => lower.endsWith(candidate));
	return suffix ? fileName.slice(0, -suffix.length) : undefined;
}

/** The router name a display name implies: `Daily Driver` → `daily-driver`. Empty when it has no letters or digits. */
export function modelRouterNameFromDisplayName(displayName: string): string {
	return displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** The file of a new router named `name` in `folder`. */
export function modelRouterFile(folder: URI, name: string): URI {
	return joinPath(folder, `${name}${MODEL_ROUTER_FILE_SUFFIXES[0]}`);
}

/**
 * What a router file is written from: a router as {@link parseModelRouter} reads one, where what has a default can be
 * left out. The `name` is for a router whose name is not its file's.
 */
type IModelRouterDraft = Pick<IModelRouter, 'description' | 'routes'> & Partial<Pick<IModelRouter, 'name' | 'displayName' | 'effort' | 'contextSize' | 'switching' | 'guidance' | 'fallback'>>;

/**
 * The text of a router file for `draft`. {@link parseModelRouter} reads the same router back from it, so a router
 * can be read, changed and written again. Comments and keys the format does not know are not part of a router.
 */
export function writeModelRouter(draft: IModelRouterDraft): string {
	const lines = [
		`version: ${MODEL_ROUTER_VERSION}`,
		...routerProperties(draft, '').map(yamlProperty),
		'routes:',
		...draft.routes.map(route => routeText(route, '  - ', '    ')),
	];
	return `${lines.join('\n')}\n`;
}

/** A key and the text of its value. */
type YamlProperty = readonly [key: string, value: string];

function yamlProperty([key, value]: YamlProperty): string {
	return `${key}: ${value}`;
}

/** The keys of a router file other than `version` and `routes`, for keys `indent` into their lines. */
function routerProperties(draft: IModelRouterDraft, indent: string): YamlProperty[] {
	const properties: YamlProperty[] = [];
	if (draft.name) {
		properties.push(['name', draft.name]);
	}
	if (draft.displayName) {
		properties.push(['display-name', yamlText(draft.displayName)]);
	}
	properties.push(['description', yamlText(draft.description, `${indent}  `)]);
	// What the parser assumes for a missing key is left out.
	if (draft.effort && draft.effort !== 'auto') {
		properties.push(['effort', draft.effort]);
	}
	if (draft.contextSize) {
		properties.push(['context-size', draft.contextSize]);
	}
	if (draft.switching && draft.switching !== 'first-turn') {
		properties.push(['switching', switchingText(draft.switching)]);
	}
	if (draft.guidance) {
		properties.push(['guidance', yamlText(draft.guidance, `${indent}  `)]);
	}
	const fallback = fallbackReference(draft);
	if (fallback) {
		properties.push(['fallback', yamlText(fallback)]);
	}
	return properties;
}

/** The keys of a route, for keys `indent` into their lines. */
function routeProperties(route: IModelRouterRoute, indent: string): YamlProperty[] {
	const valueIndent = `${indent}  `;
	const properties: YamlProperty[] = [];
	if (route.name) {
		properties.push(['name', route.name]);
	}
	// Several models are a list in preference order, on one line.
	properties.push(['model', route.models.length === 1 ? yamlText(route.models[0]) : `[${route.models.map(model => /^[\w.:/@-]+$/.test(model) ? model : JSON.stringify(model)).join(', ')}]`]);
	if (route.effort) {
		properties.push(['effort', route.effort]);
	}
	if (route.contextSize) {
		properties.push(['context-size', route.contextSize]);
	}
	// A router's only route can leave `when` out, and an empty one does not read back.
	if (route.when) {
		properties.push(['when', yamlText(route.when, valueIndent)]);
	}
	if (route.mainAgentGuidance) {
		properties.push(['guidance', yamlText(route.mainAgentGuidance, valueIndent)]);
	}
	return properties;
}

/** The lines of a route in a list of routes: its first key after `dash`, such as `  - `, and the others `indent` into their lines. */
function routeText(route: IModelRouterRoute, dash: string, indent: string): string {
	return routeProperties(route, indent).map((property, index) => `${index === 0 ? dash : indent}${yamlProperty(property)}`).join('\n');
}

/** What the form compares, by key, to tell which values of a router or a route have changed. */
const routerValues: readonly (readonly [string, (router: IModelRouter) => unknown])[] = [
	['name', router => router.name],
	['display-name', router => router.displayName],
	['description', router => router.description],
	['effort', router => router.effort],
	['context-size', router => router.contextSize],
	['switching', router => router.switching],
	['guidance', router => router.guidance],
];
const routeValues: readonly (readonly [string, (route: IModelRouterRoute) => unknown])[] = [
	['name', route => route.name],
	['model', route => route.models],
	['effort', route => route.effort],
	['context-size', route => route.contextSize],
	['when', route => route.when],
	['guidance', route => route.mainAgentGuidance],
];

/** A route of a router written over its file, with the index of the file's route it was read from. A route without one is new. */
export type IModelRouterEditRoute = IModelRouterRoute & { readonly from?: number };

/**
 * The text of a router file changed to `draft`, with only the values that changed written again: comments, keys the
 * format does not know and how the other values are written stay as they are. Routes of the file that no route of
 * `draft` is `from` are removed, and new routes are added after the others. A file that can't be changed that way,
 * such as one whose routes `draft` reorders, is written anew by {@link writeModelRouter}.
 */
export function editModelRouter(content: string, fileName: string, draft: Omit<IModelRouterDraft, 'routes'> & { readonly routes: readonly IModelRouterEditRoute[] }): string {
	const written = writeModelRouter(draft);
	// The file written anew only says what `draft` reads as, so it can be longer than a file may be: text the file has in a list or a block takes more room on one line.
	const target = parseModelRouterText(written, fileName, Number.POSITIVE_INFINITY).router;
	const current = parseModelRouter(content, fileName).router;
	if (!target || !current) {
		return written;
	}
	// Offsets are into the text the parser reads, which is without a byte order mark.
	const start = content.charCodeAt(0) === 0xFEFF ? 1 : 0;
	const edited = editModelRouterText(content.slice(start), current, target, draft.routes.map(route => route.from));
	// Only text that reads back as the router `draft` is is kept: anything else is written anew.
	return edited !== undefined && isSameRouter(parseModelRouter(edited, fileName).router, target) ? `${content.slice(0, start)}${edited}` : written;
}

/** Whether two routers are the same. One that names its first route as the fallback is the one that names none. */
function isSameRouter(a: IModelRouter | undefined, b: IModelRouter): boolean {
	return !!a && equals({ ...a, fallback: a.fallback || undefined }, { ...b, fallback: b.fallback || undefined });
}

interface ITextEdit {
	readonly start: number;
	readonly end: number;
	readonly text: string;
	/** Whole lines inserted at the start of a line. */
	readonly isLines?: boolean;
}

/** The file `text` of the router `current`, changed to `target`. `from` is, for each route of `target`, the index of the route of `current` it was read from. Undefined when the change does not fit how the file is written. */
function editModelRouterText(text: string, current: IModelRouter, target: IModelRouter, from: readonly (number | undefined)[]): string | undefined {
	const root = parse(text, []);
	const routes = root?.type === 'map' ? root.properties.find(property => property.key.value === 'routes') : undefined;
	const items = routes?.value.type === 'sequence' && routes.value.style === 'block' ? routes.value.items : undefined;
	if (root?.type !== 'map' || !routes || !items?.length || items.length !== current.routes.length || !items.every(item => item.type === 'map' && item.style === 'block' && item.properties.length)) {
		return undefined;
	}
	// The routes keep their order, and new ones come after them.
	const kept = from.filter(isDefined);
	const firstNew = from.indexOf(undefined);
	if (kept.some((index, i) => index < 0 || index >= items.length || (i > 0 && index <= kept[i - 1])) || (firstNew !== -1 && from.slice(firstNew).some(isDefined))) {
		return undefined;
	}
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const edits: ITextEdit[] = [];
	const lineStart = (offset: number) => text.lastIndexOf('\n', offset - 1) + 1;
	const nextLine = (offset: number) => {
		const end = text.indexOf('\n', offset);
		return end === -1 ? text.length : end + 1;
	};
	// Where a value ends: before the line breaks a block value takes in, and at the end of a block value's last line.
	const valueEnd = (node: YamlNode) => {
		let end = node.endOffset;
		while (end > node.startOffset && /\s/.test(text[end - 1])) {
			end--;
		}
		if (node.type === 'scalar' && (node.format === 'literal' || node.format === 'folded')) {
			const lineEnd = text.slice(end).search(/\r?\n/);
			end = lineEnd === -1 ? text.length : end + lineEnd;
		}
		return end;
	};
	const indentOf = (offset: number) => text.slice(lineStart(offset), offset);
	const isIndent = (prefix: string) => /^ *$/.test(prefix);

	/** Sets `key` of `map` to `value`, removes it when `value` is undefined, and adds it at `insertAt` with `indent` when the map has none. */
	const setProperty = (map: YamlMapNode, key: string, value: string | undefined, insertAt: number, indent: string): boolean => {
		const index = map.properties.findIndex(property => property.key.value === key);
		const property = map.properties[index];
		if (property && value !== undefined) {
			let end = valueEnd(property.value);
			if (end < property.key.endOffset) {
				return false;
			}
			// A comment on the key's line stays on it, after a value on one line or after the header of a block or list.
			let comment = '';
			if (text.slice(property.key.endOffset, end).includes('\n')) {
				comment = /^\s*:(?:\s*[|>][-+0-9]*)?(?<comment>\s+#[^\r\n]*)\r?\n/.exec(text.slice(property.key.endOffset))?.groups?.comment ?? '';
			} else {
				comment = /^(?<comment>[ \t]+#[^\r\n]*)/.exec(text.slice(end))?.groups?.comment ?? '';
				end += comment.length;
			}
			const written = yamlProperty(['', value]);
			const firstLineEnd = written.indexOf('\n');
			edits.push({ start: property.key.endOffset, end, text: firstLineEnd === -1 ? `${written}${comment}` : `${written.slice(0, firstLineEnd)}${comment}${written.slice(firstLineEnd)}` });
		} else if (property) {
			if (isIndent(indentOf(property.key.startOffset))) {
				edits.push({ start: lineStart(property.key.startOffset), end: nextLine(valueEnd(property.value)), text: '' });
			} else {
				// The first key of a list item, after its `- `: the next key takes its place.
				const next = map.properties[index + 1];
				if (!next) {
					return false;
				}
				edits.push({ start: property.key.startOffset, end: next.key.startOffset, text: '' });
			}
		} else if (value !== undefined) {
			edits.push({ start: insertAt, end: insertAt, text: `${indent}${yamlProperty([key, value])}`, isLines: true });
		}
		return true;
	};

	const rootIndent = indentOf(routes.key.startOffset);
	if (!isIndent(rootIndent)) {
		return undefined;
	}
	// Keys the file does not have yet go before its routes.
	const routerTexts = new Map(routerProperties(target, rootIndent));
	for (const [key, read] of routerValues) {
		if (!equals(read(current), read(target)) && !setProperty(root, key, routerTexts.get(key), lineStart(routes.key.startOffset), rootIndent)) {
			return undefined;
		}
	}
	// The file names its fallback in its own words, which stay while they name the route they are to. A route they
	// named can have another name by now, and another route the name they use.
	const fallback = root.properties.find(property => property.key.value === 'fallback');
	const reference = fallback ? scalar(fallback.value)?.trim() : undefined;
	const named = reference === undefined ? 0 : isModelRouterFusionFallback(reference) ? reference : findFallbackRoute(target.routes, reference);
	// A route that became the first, as the routes before it were removed, is the fallback without being named.
	const becameFirst = !!current.fallback && target.fallback === undefined;
	if ((becameFirst || named !== (target.fallback ?? 0)) && !setProperty(root, 'fallback', routerTexts.get('fallback'), lineStart(routes.key.startOffset), rootIndent)) {
		return undefined;
	}

	const itemMaps = items as YamlMapNode[];
	const itemEnd = (item: YamlMapNode) => nextLine(valueEnd(item.properties[item.properties.length - 1].value));
	const routesLine = nextLine(routes.key.endOffset);
	itemMaps.forEach((item, index) => {
		if (kept.includes(index)) {
			return;
		}
		// Comments just above a route, as far in as its `-`, are about it and go with it.
		let start = lineStart(item.startOffset);
		const dashIndent = text.slice(start).match(/^ */)![0];
		while (start > routesLine) {
			const previous = lineStart(start - 1);
			if (!text.slice(previous, start).startsWith(`${dashIndent}#`)) {
				break;
			}
			start = previous;
		}
		edits.push({ start, end: itemEnd(item), text: '' });
	});
	for (let i = 0; i < target.routes.length; i++) {
		const index = from[i];
		if (index === undefined) {
			continue;
		}
		const item = itemMaps[index];
		const indent = ' '.repeat(indentOf(item.startOffset).length);
		const routeTexts = new Map(routeProperties(target.routes[i], indent));
		for (const [key, read] of routeValues) {
			if (!equals(read(current.routes[index]), read(target.routes[i])) && !setProperty(item, key, routeTexts.get(key), itemEnd(item), indent)) {
				return undefined;
			}
		}
		// A `when` that is written again has the route's example requests in it, so a list of them goes.
		if (current.routes[index].when !== target.routes[i].when && !setProperty(item, earlierExamplesKey, undefined, itemEnd(item), indent)) {
			return undefined;
		}
	}
	// New routes are written as the file's first route is.
	const dash = indentOf(itemMaps[0].startOffset);
	if (!/^ *- +$/.test(dash)) {
		return undefined;
	}
	const appendAt = itemEnd(itemMaps[itemMaps.length - 1]);
	for (let i = 0; i < target.routes.length; i++) {
		if (from[i] === undefined) {
			edits.push({ start: appendAt, end: appendAt, text: routeText(target.routes[i], dash, ' '.repeat(dash.length)), isLines: true });
		}
	}

	// Edits at the same offset keep their order: a route's new keys come before the routes after it.
	edits.sort((a, b) => a.start - b.start || a.end - b.end);
	let result = '';
	let position = 0;
	for (const edit of edits) {
		if (edit.start < position) {
			return undefined;
		}
		result += text.slice(position, edit.start);
		if (edit.isLines) {
			// The last line of a file can end without a line break.
			result += `${result && !result.endsWith('\n') ? eol : ''}${edit.text.replace(/\n/g, eol)}${eol}`;
		} else {
			result += edit.text.replace(/\n/g, eol);
		}
		position = edit.end;
	}
	return result + text.slice(position);
}

/**
 * Text as a YAML value, quoted unless plain YAML reads it back unchanged. With `blockIndent`, several lines are
 * written as a `|` block, when a block keeps them as they are: one that starts or ends a line with white space does not.
 */
function yamlText(text: string, blockIndent?: string): string {
	const lines = text.split('\n');
	if (blockIndent !== undefined && lines.length > 1 && !/^\s/.test(lines[0]) && !lines.some(line => /\s$/.test(line))) {
		return ['|', ...lines.map(line => line ? `${blockIndent}${line}` : '')].join('\n');
	}
	if (/^[A-Za-z][\w ,.()/'-]*$/.test(text) && !text.endsWith(' ') && !/^(true|false|null|yes|no|on|off)$/i.test(text)) {
		return text;
	}
	// Single quotes keep `"` and `\` as they are, which is easier to read where text quotes a request.
	return text.includes('"') && !/[\x00-\x1f\x7f]/.test(text) ? `'${text.replace(/'/g, '\'\'')}'` : JSON.stringify(text);
}

export function modelRouterModelId(name: string): string {
	return `${MODEL_ROUTER_MODEL_ID_PREFIX}${name}`;
}

export function isModelRouterModelId(modelId: string | undefined): boolean {
	return !!modelId?.startsWith(MODEL_ROUTER_MODEL_ID_PREFIX);
}

/**
 * For a chat whose provider can't report its model: the model it runs on when `model` is a model
 * router, from its newest turn that ran on a model: the router's pick or one chosen directly.
 * Other selections are returned unchanged.
 */
export function withRoutedModel(chat: Pick<ChatState, 'turns' | 'activeTurn'>, model: ModelSelection | undefined): ModelSelection | undefined {
	if (!isModelRouterModelId(model?.id)) {
		return model;
	}
	const turns = chat.activeTurn ? [...chat.turns, chat.activeTurn] : chat.turns;
	for (let i = turns.length - 1; i >= 0; i--) {
		const routed = readUsageInfoMeta(turns[i].usage).modelRouted;
		if (routed) {
			const config = {
				...(routed.effort ? { [ReasoningEffortConfigKey]: routed.effort } : {}),
				...(routed.contextTokens !== undefined ? { [ContextSizeConfigKey]: routed.contextTokens } : {}),
			};
			return { id: routed.chosenModel, ...(Object.keys(config).length ? { config } : {}) };
		}
		// A turn with usage reached its model; one whose model change failed never did.
		const chosen = turns[i].message.model;
		if (chosen && !isModelRouterModelId(chosen.id) && turns[i].usage) {
			return chosen;
		}
	}
	return undefined;
}

const MODEL_ROUTER_DESCRIPTION_META_KEY = 'modelRouterDescription';
const MODEL_ROUTER_URI_META_KEY = 'modelRouterUri';

/** The `_meta` of a router's model row, for the model picker: its description, and its file when it has one on the agent host. */
export function createModelRouterModelMeta(description: string, uri: { toString(): string } | undefined): Record<string, unknown> {
	return { [MODEL_ROUTER_DESCRIPTION_META_KEY]: description, ...(uri ? { [MODEL_ROUTER_URI_META_KEY]: uri.toString() } : {}) };
}

/** Whether a model row is a model router's. */
export function isModelRouterRow(model: { readonly _meta?: Record<string, unknown> }): boolean {
	return readModelRouterDescription(model) !== undefined || readModelRouterUri(model) !== undefined;
}

/** A router row's file on the agent host, or `undefined` for other models and for a router a client registered. */
export function readModelRouterUri(model: { readonly _meta?: Record<string, unknown> }): string | undefined {
	const meta = model._meta;
	const value = meta ? meta[MODEL_ROUTER_URI_META_KEY] : undefined;
	return typeof value === 'string' ? value : undefined;
}

/** A router row's description, or `undefined` for other models. */
export function readModelRouterDescription(model: { readonly _meta?: Record<string, unknown> }): string | undefined {
	const meta = model._meta;
	const value = meta ? meta[MODEL_ROUTER_DESCRIPTION_META_KEY] : undefined;
	return typeof value === 'string' ? value : undefined;
}

/**
 * The key of the router a picker model id selects, if it selects one: the name of a router in the
 * host's folders. Turns record the router that routed them by this key.
 */
export function modelRouterNameFromModelId(modelId: string | undefined): string | undefined {
	return isModelRouterModelId(modelId) ? modelId!.slice(MODEL_ROUTER_MODEL_ID_PREFIX.length) : undefined;
}

/** A valid `name` written once in the file, read even when other parts of it have errors. */
function readExplicitName(root: YamlNode | undefined): string | undefined {
	const names = root?.type === 'map' ? root.properties.filter(property => property.key.value === 'name') : [];
	const name = names.length === 1 ? scalar(names[0].value) : undefined;
	return name && NAME_PATTERN.test(name) ? name : undefined;
}

/** A valid top-level `name:` line written once, for a file the YAML parser couldn't read. */
function readExplicitNameLine(content: string): string | undefined {
	const names = content.split(/\r?\n/).flatMap(line => {
		const match = /^name:[ \t]*(['"]?)([^'"#\s]*)\1[ \t]*(?:#.*)?$/.exec(line);
		return match ? [match[2]] : [];
	});
	return names.length === 1 && NAME_PATTERN.test(names[0]) ? names[0] : undefined;
}

/** Parses and checks a router file. `fileName` supplies the name when the file doesn't. */
export function parseModelRouter(content: string, fileName: string): IModelRouterParseResult {
	return parseModelRouterText(content, fileName, MODEL_ROUTER_MAX_FILE_BYTES);
}

/** {@link parseModelRouter}, for text of at most `maxBytes`. */
function parseModelRouterText(content: string, fileName: string, maxBytes: number): IModelRouterParseResult {
	const diagnostics: IModelRouterDiagnostic[] = [];
	const report = { error: diagnosticReporter(diagnostics, ModelRouterDiagnosticSeverity.Error), warning: diagnosticReporter(diagnostics, ModelRouterDiagnosticSeverity.Warning) };
	let validName: string | undefined;
	const fail = (): IModelRouterParseResult => ({ router: undefined, diagnostics, ...(validName ? { name: validName } : {}) });
	// Editors can save UTF-8 with a byte order mark, which YAML would read as part of the first key.
	if (content.charCodeAt(0) === 0xFEFF) {
		content = content.slice(1);
	}

	if (VSBuffer.fromString(content).byteLength > maxBytes) {
		report.error(`A model router file is at most ${MODEL_ROUTER_MAX_FILE_BYTES / 1024} KiB.`);
		return fail();
	}

	const yamlErrors: YamlParseError[] = [];
	let root: YamlNode | undefined;
	try {
		root = parse(content, yamlErrors);
	} catch (e) {
		report.error(`YAML: ${e instanceof Error ? e.message : String(e)}`);
		validName = readExplicitNameLine(content);
		return fail();
	}
	validName = readExplicitName(root);
	for (const yamlError of yamlErrors) {
		report.error(`YAML: ${yamlError.message}`, yamlError);
	}
	if (!root || root.type !== 'map' || root.style !== 'block') {
		report.error('A model router is a YAML map with `version`, `description` and `routes`.', root);
		return fail();
	}
	checkYamlSubset(content, root, report);
	checkNoTrailingContent(content, root, report);
	if (hasError(diagnostics)) {
		return fail();
	}

	const values = new Map(root.properties.map(property => [property.key.value, property]));
	for (const property of root.properties) {
		const removed = removedTopLevelKeys.get(property.key.value);
		if (removed) {
			// `playbooks` held the routes, so a file that still has them can't be used; `roles` only added to them.
			(property.key.value === 'playbooks' ? report.error : report.warning)(removed, property.key);
		} else if (reservedTopLevelKeys.has(property.key.value)) {
			report.warning(`\`${property.key.value}\` is reserved for a later version and is ignored.`, property.key);
		} else if (!topLevelKeys.has(property.key.value)) {
			report.warning(`Unknown key \`${property.key.value}\` is ignored.`, property.key);
		}
	}

	const version = values.get('version');
	if (!version) {
		report.error(`Add \`version: ${MODEL_ROUTER_VERSION}\`.`);
	} else if (scalar(version.value) !== String(MODEL_ROUTER_VERSION)) {
		report.error(`Unsupported version \`${scalar(version.value) ?? '?'}\`. This version of VS Code reads version ${MODEL_ROUTER_VERSION}.`, version.value);
	}

	const fileNameRouter = modelRouterNameFromFileName(fileName);
	const nameProperty = values.get('name');
	const name = nameProperty ? scalar(nameProperty.value) : fileNameRouter;
	if (!name || !NAME_PATTERN.test(name)) {
		report.error('The name must be lowercase letters, digits and single hyphens, like `daily-driver`.', nameProperty?.value);
	} else {
		validName = name;
	}

	const descriptionProperty = values.get('description');
	const description = descriptionProperty ? scalar(descriptionProperty.value)?.trim() : undefined;
	if (!description) {
		report.error('Add a `description`; it is shown in the model picker.', descriptionProperty?.value);
	} else if (description.length > MAX_DESCRIPTION_CHARS) {
		report.error(`The description is longer than ${MAX_DESCRIPTION_CHARS} characters.`, descriptionProperty?.value);
	}

	const displayNameProperty = values.get('display-name');
	// The picker shows it on one line.
	const displayName = displayNameProperty ? scalar(displayNameProperty.value)?.trim().replace(/\s+/g, ' ') : undefined;
	if (displayNameProperty && !displayName) {
		report.error('`display-name` is the name the model picker shows.', displayNameProperty.value);
	} else if (displayName && displayName.length > MAX_DISPLAY_NAME_CHARS) {
		report.error(`The display name is longer than ${MAX_DISPLAY_NAME_CHARS} characters.`, displayNameProperty?.value);
	}

	const effort = parseEffort(values.get('effort')?.value, routerEfforts, 'auto', '`effort`', report) as ModelRouterEffort;
	const contextSize = parseContextSize(values.get('context-size')?.value, '`context-size`', report);

	const switchingProperty = values.get('switching');
	let switching: ModelRouterSwitching = 'first-turn';
	if (switchingProperty) {
		const value = scalar(switchingProperty.value);
		const read = readSwitching(value);
		if (read) {
			switching = read;
		} else if (value === 'mid-turn') {
			report.warning('`switching: mid-turn` is reserved for a later version; this router routes on the first turn only.', switchingProperty.value);
		} else {
			report.error('`switching` is `true` or `false`.', switchingProperty.value);
		}
	}

	const guidanceProperty = values.get('guidance');
	const guidance = guidanceProperty ? scalar(guidanceProperty.value)?.trim() : '';
	if (guidance === undefined) {
		report.error('`guidance` is text.', guidanceProperty?.value);
	}

	const fallbackProperty = values.get('fallback');
	const fallbackReference = fallbackProperty ? scalar(fallbackProperty.value)?.trim() : undefined;
	// Copilot Fusion is one more answer for the decision model, beside the router's own routes.
	const fusionFallback = isModelRouterFusionFallback(fallbackReference) ? fallbackReference : undefined;
	const fallsBackToFusion = fusionFallback !== undefined;
	const maxRoutes = fallsBackToFusion ? MODEL_ROUTER_MAX_ROUTES - 1 : MODEL_ROUTER_MAX_ROUTES;

	const routes: IModelRouterRoute[] = [];
	const routesProperty = values.get('routes');
	if (!routesProperty || routesProperty.value.type !== 'sequence') {
		// A file still written as `playbooks` was told how to rewrite it above.
		if (!values.has('playbooks')) {
			report.error('Add `routes`: a list of models, each with `model` and `when`.', routesProperty?.value);
		}
	} else {
		const items = routesProperty.value.items;
		const seenModels = new Map<string, number>();
		const seenNames = new Map<string, number>();
		items.forEach((item, index) => {
			const route = parseRoute(item, index, items.length === 1 && !fallsBackToFusion, report);
			if (!route) {
				return;
			}
			const label = modelRouterRouteLabel(route, index);
			if (effort === 'off' && route.effort) {
				report.warning(`${label}'s \`effort\` is ignored because the router's \`effort\` is \`off\`.`, item);
			}
			if (isModelRouterFusionFallback(route.name)) {
				report.error(`The name \`${route.name}\` is Copilot Fusion's; give the route another name.`, item);
			}
			if (route.name) {
				const previous = seenNames.get(route.name);
				if (previous !== undefined) {
					report.error(`The name \`${route.name}\` is already route ${previous + 1}'s; each name belongs to one route.`, item);
				}
				seenNames.set(route.name, index);
			} else {
				// A route without a name is identified by its model, so each model belongs to one such route.
				for (const model of route.models) {
					const key = normalizeModelReference(model);
					const previous = seenModels.get(key);
					if (previous !== undefined) {
						report.error(`\`${model}\` is already in route ${previous + 1}; each model belongs to one route, unless the routes have a \`name\`.`, item);
					}
					seenModels.set(key, index);
				}
			}
			routes.push(route);
		});
		if (items.length > maxRoutes || items.length < MODEL_ROUTER_MIN_ROUTES) {
			report.error(fallsBackToFusion
				? `A router that falls back to Copilot Fusion has ${MODEL_ROUTER_MIN_ROUTES} to ${maxRoutes} routes of its own; this one has ${items.length}.`
				: `A router has ${MODEL_ROUTER_MIN_ROUTES} to ${MODEL_ROUTER_MAX_ROUTES} routes; this one has ${items.length}.`, routesProperty.value);
		}
	}

	let fallback: IModelRouter['fallback'];
	if (fallsBackToFusion) {
		fallback = fusionFallback;
	} else if (fallbackProperty) {
		const index = fallbackReference ? findFallbackRoute(routes, fallbackReference) : -1;
		if (index === -1) {
			// A route that could not be read has said so, and can be the one named.
			if (routesProperty?.value.type === 'sequence' && routes.length === routesProperty.value.items.length) {
				report.error(`\`fallback\` is the \`name\` of one of the routes, the \`model\` of one that has no name, or \`${MODEL_ROUTER_FUSION_FALLBACK}\`.`, fallbackProperty.value);
			}
		} else {
			fallback = index;
		}
	}

	if (modelRouterDecisionTextBytes(guidance ?? '', routes) > MODEL_ROUTER_MAX_DECISION_TEXT_BYTES) {
		report.error(`The guidance and every \`when\` together are too long: at most ${MODEL_ROUTER_MAX_DECISION_TEXT_BYTES / 1024} KiB is sent with each decision.`);
	}

	if (hasError(diagnostics) || !name || !description || guidance === undefined) {
		return fail();
	}
	return {
		router: {
			name, description, effort, switching, guidance, routes,
			...(displayName ? { displayName } : {}),
			...(contextSize ? { contextSize } : {}),
			...(fallback !== undefined ? { fallback } : {}),
		},
		diagnostics,
		name,
	};
}

/** The size of the router text sent with each decision, measured as the runtime measures requests. */
export function modelRouterDecisionTextBytes(guidance: string, routes: readonly Pick<IModelRouterRoute, 'when'>[]): number {
	return VSBuffer.fromString(JSON.stringify([guidance, routes.map(route => route.when)])).byteLength;
}

interface IReporter {
	error(message: string, range?: IRange): void;
	warning(message: string, range?: IRange): void;
}

function diagnosticReporter(diagnostics: IModelRouterDiagnostic[], severity: ModelRouterDiagnosticSeverity) {
	return (message: string, range?: IRange) => diagnostics.push({ severity, message, ...(range ? { startOffset: range.startOffset, endOffset: range.endOffset } : {}) });
}

function hasError(diagnostics: readonly IModelRouterDiagnostic[]): boolean {
	return diagnostics.some(diagnostic => diagnostic.severity === ModelRouterDiagnosticSeverity.Error);
}

/** How messages name a route: by its name, else by its place in the list. */
export function modelRouterRouteLabel(route: Pick<IModelRouterRoute, 'name'>, index: number): string {
	return route.name ? `Route \`${route.name}\`` : `Route ${index + 1}`;
}

/** The index of the route a file's `fallback` names: the one with that name, else the one without a name that lists that model. -1 when there is none. */
function findFallbackRoute(routes: readonly Pick<IModelRouterRoute, 'name' | 'models'>[], reference: string): number {
	const named = routes.findIndex(route => route.name === reference);
	return named !== -1 ? named : routes.findIndex(route => !route.name && route.models.some(model => isSameModelReference(model, reference)));
}

/**
 * What a file's `fallback` names the router's fallback route by: its name, or its first model when it has none.
 * A model that is also the name of a route would name that route, so it is written with its vendor, which no name has.
 * Undefined for a router that names none, which falls back to its first route.
 */
function fallbackReference(router: Pick<IModelRouter, 'fallback' | 'routes'>): string | undefined {
	if (typeof router.fallback === 'string') {
		return router.fallback;
	}
	const route = router.fallback !== undefined ? router.routes.at(router.fallback) : undefined;
	if (!route || route.name) {
		return route?.name;
	}
	const model = route.models[0];
	return router.routes.some(other => other.name === model) ? `${COPILOT_VENDOR}/${model}` : model;
}

function parseRoute(item: YamlNode, index: number, isOnlyRoute: boolean, report: IReporter): IModelRouterRoute | undefined {
	const position = `Route ${index + 1}`;
	if (item.type !== 'map') {
		report.error(`${position} needs \`model\` and \`when\`.`, item);
		return undefined;
	}
	const values = new Map(item.properties.map(property => [property.key.value, property]));
	for (const property of item.properties) {
		if (!routeKeys.has(property.key.value) && property.key.value !== earlierExamplesKey) {
			report.warning(`Unknown key \`${property.key.value}\` in ${position.toLowerCase()} is ignored.`, property.key);
		}
	}

	const nameProperty = values.get('name');
	const name = nameProperty ? scalar(nameProperty.value) : undefined;
	if (nameProperty && (!name || !NAME_PATTERN.test(name))) {
		report.error(`${position}'s \`name\` is lowercase letters, digits and single hyphens, like \`bug-fix\`.`, nameProperty.value);
		return undefined;
	}
	const label = modelRouterRouteLabel({ name }, index);

	const modelProperty = values.get('model');
	const models = modelProperty ? scalarList(modelProperty.value) : undefined;
	if (!models?.length || models.some(model => !isModelReference(model))) {
		report.error(`${label} needs \`model\`: a model id like \`claude-haiku-5.5\` or \`anthropic/claude-haiku-4-5\`, or a list of them in preference order.`, modelProperty?.value ?? item);
		return undefined;
	}

	const whenProperty = values.get('when');
	const ownWhen = whenProperty ? scalar(whenProperty.value)?.trim() ?? '' : '';
	// Nothing is decided for a router's only route, so it can leave `when` out.
	if (!ownWhen && (whenProperty || !isOnlyRoute)) {
		report.error(`${label} needs \`when\`: when to use this model.`, whenProperty?.value ?? item);
		return undefined;
	}

	// A list of example requests, from an earlier version, is the end of `when`, in the words the decision model was given it.
	const examplesProperty = values.get(earlierExamplesKey);
	const examples = examplesProperty ? scalarList(examplesProperty.value)?.filter(Boolean) : [];
	if (!examples) {
		report.warning(`${label}'s \`examples\` is ignored: write example requests in \`when\`.`, examplesProperty?.value);
	}
	const when = [ownWhen, ...(examples?.length ? [`Examples: ${examples.map(example => JSON.stringify(example)).join('; ')}`] : [])].filter(Boolean).join(' ');

	const effort = parseEffort(values.get('effort')?.value, reasoningEffortLevels, undefined, `${label}'s \`effort\``, report) as ModelRouterEffortLevel | undefined;
	const contextSize = parseContextSize(values.get('context-size')?.value, `${label}'s \`context-size\``, report);

	const guidanceProperty = values.get('guidance');
	const mainAgentGuidance = guidanceProperty ? scalar(guidanceProperty.value)?.trim() : '';
	if (mainAgentGuidance === undefined) {
		report.error(`${label}'s \`guidance\` is text.`, guidanceProperty?.value);
		return undefined;
	}
	if (mainAgentGuidance.length > MAX_ROUTE_GUIDANCE_CHARS) {
		report.error(`${label}'s \`guidance\` is too long: at most ${MAX_ROUTE_GUIDANCE_CHARS} characters.`, guidanceProperty?.value);
	}
	return { models, when, ...(effort ? { effort } : {}), ...(contextSize ? { contextSize } : {}), ...(name ? { name } : {}), ...(mainAgentGuidance ? { mainAgentGuidance } : {}) };
}

function parseEffort(node: YamlNode | undefined, allowed: readonly string[], fallback: string | undefined, label: string, report: IReporter): string | undefined {
	if (!node) {
		return fallback;
	}
	const value = scalar(node);
	if (value !== undefined && allowed.includes(value)) {
		return value;
	}
	report.error(`${label} is ${allowed.map(level => `\`${level}\``).join(', ')}.`, node);
	return fallback;
}

function parseContextSize(node: YamlNode | undefined, label: string, report: IReporter): ModelRouterContextSize | undefined {
	if (!node) {
		return undefined;
	}
	const value = scalar(node);
	const size = contextSizes.find(candidate => candidate === value);
	if (size) {
		return size;
	}
	report.error(`${label} is \`default\` or \`long\`.`, node);
	return undefined;
}

function scalar(node: YamlNode): string | undefined {
	return node.type === 'scalar' ? node.value : undefined;
}

function scalarList(node: YamlNode): string[] | undefined {
	if (node.type === 'scalar') {
		return node.value.trim() ? [node.value.trim()] : [];
	}
	if (node.type !== 'sequence') {
		return undefined;
	}
	const values = node.items.map(scalar);
	return values.every((value): value is string => value !== undefined) ? values.map(value => value.trim()) : undefined;
}

// ---- The YAML subset ---------------------------------------------------------

/**
 * Rejects what the shared parser accepts silently: flow maps, flow lists without commas,
 * unterminated quotes and malformed escapes.
 */
function checkYamlSubset(content: string, node: YamlNode, report: IReporter): void {
	switch (node.type) {
		case 'scalar':
			checkQuotedScalar(content, node, report);
			return;
		case 'map':
			if (node.style === 'flow') {
				report.error('`{ … }` maps are not supported; put each key on its own line.', node);
				return;
			}
			for (const property of node.properties) {
				checkQuotedScalar(content, property.key, report);
				checkYamlSubset(content, property.value, report);
			}
			return;
		case 'sequence':
			if (node.style === 'flow') {
				if (content[node.endOffset - 1] !== ']') {
					report.error('This `[` list is not closed with `]`.', node);
				}
				node.items.forEach((item, index) => {
					if (item.type !== 'scalar') {
						report.error('A `[ … ]` list holds plain values only.', item);
					} else if (index > 0 && !content.slice(node.items[index - 1].endOffset, item.startOffset).includes(',')) {
						report.error('Separate the values in a `[ … ]` list with commas.', item);
					}
				});
			}
			for (const item of node.items) {
				checkYamlSubset(content, item, report);
			}
			return;
	}
}

/** The escapes the shared parser decodes; it keeps any other backslash as written. */
const simpleEscapes = new Set(['0', 'a', 'b', 't', 'n', 'v', 'f', 'r', 'e', ' ', '"', '/', '\\', '_']);
const hexEscapeLengths: Record<string, number> = { x: 2, u: 4, U: 8 };

function checkQuotedScalar(content: string, node: YamlScalarNode, report: IReporter): void {
	// The shared parser reads `&anchor` and `*alias` as plain text, which would send the alias, not what it names.
	if (node.format === 'none' && (content[node.startOffset] === '&' || content[node.startOffset] === '*')) {
		report.error('Anchors (`&`) and aliases (`*`) are not supported; quote text that starts with `&` or `*`.', node);
		return;
	}
	if (node.format !== 'single' && node.format !== 'double') {
		return;
	}
	const quote = node.format === 'single' ? '\'' : '"';
	const end = node.endOffset;
	let index = node.startOffset + 1;
	while (index < end) {
		const ch = content[index];
		if (quote === '\'' && ch === '\'') {
			if (content[index + 1] === '\'' && index + 1 < end) {
				index += 2;
				continue;
			}
			break;
		}
		if (quote === '"' && ch === '"') {
			break;
		}
		if (quote === '"' && ch === '\\') {
			const next = content[index + 1];
			if (next === '\n' || next === '\r') {
				index += 2;
				continue;
			}
			const hexLength = next !== undefined ? hexEscapeLengths[next] : undefined;
			if (hexLength !== undefined) {
				const hex = content.slice(index + 2, index + 2 + hexLength);
				const codePoint = /^[0-9a-fA-F]+$/.test(hex) && hex.length === hexLength ? parseInt(hex, 16) : undefined;
				if (codePoint === undefined || codePoint > 0x10FFFF || (codePoint >= 0xD800 && codePoint <= 0xDFFF)) {
					report.error(`\`\\${next}\` needs ${hexLength} hex digits naming a valid character.`, { startOffset: index, endOffset: Math.min(index + 2 + hexLength, end) });
					return;
				}
				index += 2 + hexLength;
				continue;
			}
			if (next === undefined || !simpleEscapes.has(next)) {
				report.error(`\`\\${next ?? ''}\` is not a YAML escape; write \`\\\\\` for a backslash.`, { startOffset: index, endOffset: Math.min(index + 2, end) });
				return;
			}
			index += 2;
			continue;
		}
		index++;
	}
	if (index !== end - 1) {
		report.error(index >= end ? 'This quoted value is missing its closing quote.' : 'Unexpected text after the closing quote.', node);
	}
}

/** The shared parser stops at the first thing it doesn't understand; anything left over is an error. */
function checkNoTrailingContent(content: string, root: YamlNode, report: IReporter): void {
	const unread = findUnreadModelRouterLine(content, root);
	if (unread) {
		report.error('This line is not part of the router; check its indentation.', unread);
	}
}

/** The first line after `root` that is not empty or a comment: where the shared parser stopped reading `content`, when that is before its end. */
export function findUnreadModelRouterLine(content: string, root: YamlNode): { readonly startOffset: number; readonly endOffset: number } | undefined {
	const rest = content.slice(root.endOffset);
	let offset = root.endOffset;
	for (const line of rest.split('\n')) {
		if (!/^\s*(#.*)?$/.test(line)) {
			const start = offset + line.length - line.trimStart().length;
			return { startOffset: start, endOffset: offset + line.length };
		}
		offset += line.length + 1;
	}
	return undefined;
}

// ---- Model references ------------------------------------------------------

const COPILOT_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const VENDOR = /^[a-z0-9][a-z0-9._-]*$/;
const COPILOT_VENDOR = 'copilot';

/** A Copilot model id, or `<vendor>/<id>` / `<vendor>/<group>/<id>` for a model on the user's own key. */
function isModelReference(reference: string): boolean {
	const { vendor, id } = splitModelReference(reference);
	return vendor === COPILOT_VENDOR ? COPILOT_MODEL_ID.test(id) : VENDOR.test(vendor) && id.length > 0 && id.trim() === id;
}

/** Versions are written with dots or dashes depending on the provider, so `claude-opus-4.8` matches `claude-opus-4-8`. */
function normalizeModelId(id: string): string {
	return id.toLowerCase().replace(/\./g, '-');
}

/** Whether two references name the same model, as the check that each model belongs to one route compares them. */
export function isSameModelReference(a: string, b: string): boolean {
	return normalizeModelReference(a) === normalizeModelReference(b);
}

function normalizeModelReference(reference: string): string {
	const { vendor, id } = splitModelReference(reference);
	return `${vendor}/${normalizeModelId(id)}`;
}

/** `anthropic/claude-haiku-4-5` → vendor `anthropic`; a bare id or `copilot/<id>` is a Copilot model. */
export function splitModelReference(reference: string): { readonly vendor: string; readonly id: string } {
	const slash = reference.indexOf('/');
	return slash < 0 ? { vendor: COPILOT_VENDOR, id: reference } : { vendor: reference.slice(0, slash).toLowerCase(), id: reference.slice(slash + 1) };
}

/**
 * Whether `model` is the one `reference` names. BYOK models are matched by vendor and id, ignoring the user's group name.
 * Not handled yet: groups that differ only in case or dots, an exact id that is also another group's shorthand, and on-device models.
 */
function modelMatchesReference(model: IAgentModelInfo, reference: string): boolean {
	const { vendor, id } = splitModelReference(reference);
	const byok = readAgentModelByokIdentifier(model);
	if (vendor === COPILOT_VENDOR) {
		return !byok && normalizeModelId(model.id) === normalizeModelId(id);
	}
	if (!byok) {
		return false;
	}
	// BYOK models are registered as `<vendor>/<group>/<id>` or `<vendor>/<id>`, and ids may contain `/`.
	const slash = byok.indexOf('/');
	if (slash < 0 || byok.slice(0, slash).toLowerCase() !== vendor) {
		return false;
	}
	const rest = byok.slice(slash + 1);
	const wanted = normalizeModelId(id);
	const groupSlash = rest.indexOf('/');
	return normalizeModelId(rest) === wanted || (groupSlash >= 0 && normalizeModelId(rest.slice(groupSlash + 1)) === wanted);
}

export type ModelReferenceMatch =
	| { readonly kind: 'model'; readonly model: IAgentModelInfo }
	/** `families` are the family names to write instead, when the reference names more than one family. */
	| { readonly kind: 'ambiguous'; readonly models: readonly IAgentModelInfo[]; readonly families?: readonly string[] }
	/** The reference names a family that has only experimental models, which a family never picks. `models` are its newest. */
	| { readonly kind: 'experimental'; readonly models: readonly IAgentModelInfo[] };

/**
 * The one model `reference` names, or every candidate when it names more than one. A reference
 * that is no model's id can name a family, such as `opus`: see {@link matchModelFamily}.
 */
export function matchModelReference(models: readonly IAgentModelInfo[], reference: string): ModelReferenceMatch | undefined {
	const matches = models.filter(model => modelMatchesReference(model, reference));
	if (matches.length === 0) {
		return matchModelFamily(models, reference);
	}
	return matches.length === 1 ? { kind: 'model', model: matches[0] } : { kind: 'ambiguous', models: matches };
}

interface IModelIdParts {
	readonly words: readonly string[];
	readonly version: readonly number[];
	/** The date of a dated snapshot, such as 20250805 or 2025, 8, 7. */
	readonly date: readonly number[];
}

/**
 * A model id's words, version and snapshot date: `gpt-5.1-mini` is `gpt`, `mini` and 5, 1.
 * A number can follow a word and be followed by one letter: `llama3` is `llama` and 3, and
 * `gpt-4o` is `gpt` and 4.
 */
function modelIdParts(id: string): IModelIdParts {
	const words: string[] = [];
	const version: number[] = [];
	const date: number[] = [];
	for (const part of id.toLowerCase().split(/[-._:]+/)) {
		const { word, number } = /^(?<word>[a-z]*)(?<number>\d+)[a-z]?$/.exec(part)?.groups ?? {};
		if (number === undefined) {
			if (part) {
				words.push(part);
			}
			continue;
		}
		if (word && word !== 'v') {
			words.push(word);
		}
		if (date.length > 0 || number.length >= 4) {
			// A year or a whole date, and what follows it, says when a snapshot was made, not which version it is.
			// A date written together is its year, month and day, as one written apart.
			date.push(...(number.length === 8 ? [number.slice(0, 4), number.slice(4, 6), number.slice(6)] : [number]).map(Number));
		} else {
			version.push(Number(number));
		}
	}
	return { words, version, date };
}

function compareNumbers(a: readonly number[], b: readonly number[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const difference = (a[i] ?? -1) - (b[i] ?? -1);
		if (difference !== 0) {
			return difference;
		}
	}
	return 0;
}

/** Which of two models of a family is newer: by version, then an id without a date, which is the provider's alias for its newest snapshot, then by date. */
function compareNewness(a: IModelIdParts, b: IModelIdParts): number {
	return compareNumbers(a.version, b.version)
		|| Number(a.date.length === 0) - Number(b.date.length === 0)
		|| compareNumbers(a.date, b.date);
}

/**
 * The newest model of the family `reference` names. A family is a model id without its version:
 * `opus` or `claude-opus` for `claude-opus-5.5`, `gpt-mini` for `gpt-5-mini`. A model belongs
 * when its id has every word of the reference; the models with the fewest other words are the
 * family, so `gpt` is not `gpt-5-mini`.
 *
 * The family is decided before looking at which of its models can be used: a family with none
 * is unavailable, never replaced by a variant of it. Within the family, experimental models
 * never count, since a router would otherwise move to an internal or early-access model the day
 * it appears, and models that policy turned off are passed over while another can be used.
 *
 * For a model on the user's own key the family is the last segment, `<vendor>/<group>/<family>`.
 * What comes before it is written in full or without the group, as for an exact id, and the
 * same family in two groups is two families.
 */
function matchModelFamily(models: readonly IAgentModelInfo[], reference: string): ModelReferenceMatch | undefined {
	const { vendor, id } = splitModelReference(reference);
	const lastSlash = id.lastIndexOf('/');
	const family = id.slice(lastSlash + 1);
	const wantedPath = lastSlash < 0 ? '' : normalizeModelId(id.slice(0, lastSlash));
	const wanted = modelIdParts(family);
	// A digit names a version, as in `claude-opus-5` or `gpt-4o`, and a version asks for that model.
	if (/\d/.test(family) || wanted.words.length === 0 || (vendor === COPILOT_VENDOR && lastSlash >= 0)) {
		return undefined;
	}
	const candidates = models.flatMap(model => {
		const byok = readAgentModelByokIdentifier(model);
		let modelId = model.id;
		let path = '';
		if (vendor !== COPILOT_VENDOR) {
			// `<vendor>/<group>/<id>` or `<vendor>/<id>`, where the id can have a path of its own.
			const slash = byok?.indexOf('/') ?? -1;
			if (!byok || slash < 0 || byok.slice(0, slash).toLowerCase() !== vendor) {
				return [];
			}
			const rest = byok.slice(slash + 1);
			const last = rest.lastIndexOf('/');
			path = last < 0 ? '' : rest.slice(0, last);
			const groupSlash = path.indexOf('/');
			const pathWithoutGroup = groupSlash < 0 ? '' : path.slice(groupSlash + 1);
			if (normalizeModelId(path) !== wantedPath && normalizeModelId(pathWithoutGroup) !== wantedPath) {
				return [];
			}
			modelId = rest.slice(last + 1);
		} else if (byok) {
			return [];
		}
		const parts = modelIdParts(modelId);
		return wanted.words.every(word => parts.words.includes(word)) ? [{ model, path, ...parts }] : [];
	});
	if (candidates.length === 0) {
		return undefined;
	}
	const newestOf = (family: typeof candidates) => {
		const newest = family.reduce((best, candidate) => compareNewness(candidate, best) > 0 ? candidate : best);
		return family.filter(candidate => compareNewness(candidate, newest) === 0).map(candidate => candidate.model);
	};
	const fewestWords = Math.min(...candidates.map(candidate => candidate.words.length));
	const closest = candidates.filter(candidate => candidate.words.length === fewestWords);
	const families = new Map<string, typeof closest>();
	for (const candidate of closest) {
		const name = `${vendor === COPILOT_VENDOR ? '' : `${vendor}/`}${candidate.path ? `${candidate.path}/` : ''}${candidate.words.join('-')}`;
		families.set(name, [...families.get(name) ?? [], candidate]);
	}
	if (families.size > 1) {
		return { kind: 'ambiguous', models: [...families.values()].flatMap(newestOf), families: [...families.keys()] };
	}
	const released = closest.filter(candidate => !isAgentModelExperimental(candidate.model));
	if (released.length === 0) {
		return { kind: 'experimental', models: newestOf(closest) };
	}
	// With every released model turned off, the newest is returned for the caller to report.
	const usable = released.filter(candidate => candidate.model.policyState !== PolicyState.Disabled);
	const newest = newestOf(usable.length > 0 ? usable : released);
	return newest.length === 1 ? { kind: 'model', model: newest[0] } : { kind: 'ambiguous', models: newest };
}

/** Whether `reference` is one of the entries of the `model` of a route, or of one merged into it, however its version is written. */
export function routeListsModel(route: IResolvedModelRoute, reference: string): boolean {
	const wanted = normalizeModelReference(reference);
	return [route.route, ...route.merged ?? []].some(({ models }) => models.some(model => normalizeModelReference(model) === wanted));
}

/** Efforts a model accepts, from its config schema, in the canonical low-to-high order. */
export function supportedModelEfforts(model: IAgentModelInfo | undefined): readonly ModelRouterEffortLevel[] {
	const values = model?.configSchema?.properties[ReasoningEffortConfigKey]?.enum;
	const supported = new Set(values?.filter((value): value is string => typeof value === 'string'));
	return reasoningEffortLevels.filter(level => supported.has(level));
}

/** A model's context windows in tokens, smallest first. Fewer than two means it offers no choice. */
export function modelContextSizes(model: IAgentModelInfo | undefined): readonly number[] {
	const values = model?.configSchema?.properties[ContextSizeConfigKey]?.enum ?? [];
	return values.filter((value): value is number => typeof value === 'number' && value > 0).sort((a, b) => a - b);
}

/** The context window, in tokens, that a `context-size` selects on a model: its largest for `long`, when it has more than one, and its smallest for `default`. */
export function modelContextSizeTokens(model: IAgentModelInfo | undefined, size: ModelRouterContextSize): number | undefined {
	const sizes = modelContextSizes(model);
	return size === 'long' ? (sizes.length > 1 ? sizes[sizes.length - 1] : undefined) : sizes[0];
}

/** The context window, in tokens, a model runs on when nothing selects one. For some models that is the larger window. */
export function modelDefaultContextSize(model: IAgentModelInfo | undefined): number | undefined {
	const value = model?.configSchema?.properties[ContextSizeConfigKey]?.default;
	return typeof value === 'number' ? value : undefined;
}

/** The name a router is shown by: its `display-name`, else its file name. */
export function modelRouterLabel(router: Pick<IModelRouter, 'name' | 'displayName'>): string {
	return router.displayName ?? router.name;
}

// ---- Resolution against the user's models ------------------------------------

export interface IResolvedModelRoute {
	readonly route: IModelRouterRoute;
	readonly model: IAgentModelInfo;
	/** The reference that matched, which is not the route's first when a fallback was used. */
	readonly reference: string;
	readonly supportedEfforts: readonly ModelRouterEffortLevel[];
	/** The fixed effort for this route (the route's, else the router's), when the model supports it. */
	readonly effort?: ModelRouterEffortLevel;
	/** The context window for this route (the route's, else the router's), when the model offers a choice. */
	readonly contextSize?: ModelRouterContextSize;
	/** The model's retirement notice, when the service has announced one. */
	readonly retiring?: string;
	/** Later routes without a name that landed on the same model. They are not routes of their own, and a chat that was on one is on this route. */
	readonly merged?: readonly IModelRouterRoute[];
	/** Copilot Fusion as a router's fallback, which is no route of the router's file: its name and its `when` are not the user's. */
	readonly isFusion?: boolean;
	/** The level of the host's Auto model that Copilot Fusion runs at, when the account has the level the router names. */
	readonly fusionTier?: string;
}

/** Why a model that a route names was found but cannot be used. `candidates` are the ids or families to name instead. */
export type ModelRouterUnusableModel =
	| { readonly kind: 'experimental'; readonly reference: string; readonly candidates: readonly string[] }
	| { readonly kind: 'ambiguousModel'; readonly reference: string; readonly candidates: readonly string[] }
	| { readonly kind: 'ambiguousFamily'; readonly reference: string; readonly candidates: readonly string[] }
	| { readonly kind: 'disabledByPolicy'; readonly model: string };

/** A route that is left out of a router, and why. `index` is its place in the router's list, from 0. */
export type ModelRouterSkippedRoute = { readonly route: Pick<IModelRouterRoute, 'name' | 'models'>; readonly index: number } & (
	/** None of its models can be used: they are not on the account, or they are `unusable`. */
	| { readonly reason: 'unavailable'; readonly unusable: readonly ModelRouterUnusableModel[] }
	/** `key` is its name and another route's model, or its model and another route's name, so a pick could mean either. */
	| { readonly reason: 'sharedKey'; readonly key: string }
);

export interface IModelRouterResolution {
	/** Usable routes, in the router's order. Copilot Fusion comes last, when the router falls back to it and the account has it. */
	readonly routes: readonly IResolvedModelRoute[];
	/**
	 * The route a chat runs on when none clearly fits: the router's `fallback`, and the first usable
	 * route when it names none or the one it names is left out. Undefined without usable routes.
	 */
	readonly fallback: IResolvedModelRoute | undefined;
	readonly diagnostics: readonly IModelRouterDiagnostic[];
	/** The routes that are left out. `diagnostics` has a warning for each, in English. */
	readonly skipped: readonly ModelRouterSkippedRoute[];
}

/** Whether a router may pick `model`: models that route themselves never are. */
export function isRoutableModel(model: Pick<IAgentModelInfo, 'id'>): boolean {
	return model.id !== 'auto' && !isModelRouterModelId(model.id) && !isCopilotHydraFusionModelId(model.id);
}

/**
 * Matches each route to a model the user has. A route whose models are all unavailable is
 * skipped rather than failing, so a shared router still works for someone without one of them.
 */
export function resolveModelRouter(router: IModelRouter, models: readonly IAgentModelInfo[]): IModelRouterResolution {
	const diagnostics: IModelRouterDiagnostic[] = [];
	const warning = diagnosticReporter(diagnostics, ModelRouterDiagnosticSeverity.Warning);
	const skipped: ModelRouterSkippedRoute[] = [];
	const code = (values: readonly string[]) => values.map(value => `\`${value}\``).join(', ');
	const idOf = (model: IAgentModelInfo) => readAgentModelByokIdentifier(model) ?? model.id;
	const routable = models.filter(isRoutableModel);
	const routes: IResolvedModelRoute[] = [];
	const used = new Set<string>();
	const merged = new Map<string, IModelRouterRoute[]>();
	router.routes.forEach((route, index) => {
		const label = modelRouterRouteLabel(route, index);
		// Said with the route when it ends up left out.
		const unusable: ModelRouterUnusableModel[] = [];
		let match: { model: IAgentModelInfo; reference: string } | undefined;
		for (const reference of route.models) {
			const result = matchModelReference(routable, reference);
			if (!result) {
				continue;
			}
			if (result.kind === 'experimental') {
				const candidates = result.models.map(idOf);
				unusable.push({ kind: 'experimental', reference, candidates });
				warning(`${label}: \`${reference}\` matches only experimental models, which a family never picks; use the id of one, such as ${code(candidates)}.`);
				continue;
			}
			if (result.kind === 'ambiguous') {
				if (result.families) {
					unusable.push({ kind: 'ambiguousFamily', reference, candidates: result.families });
					warning(`${label}: \`${reference}\` matches more than one model family; use one of ${code(result.families)}.`);
				} else {
					const candidates = result.models.map(idOf);
					unusable.push({ kind: 'ambiguousModel', reference, candidates });
					warning(`${label}: \`${reference}\` matches more than one model; use one of ${code(candidates)}.`);
				}
				continue;
			}
			if (result.model.policyState === PolicyState.Disabled) {
				unusable.push({ kind: 'disabledByPolicy', model: result.model.name });
				warning(`${label}: ${result.model.name} is disabled by policy.`);
				continue;
			}
			match = { model: result.model, reference };
			break;
		}
		if (!match) {
			skipped.push({ route, index, reason: 'unavailable', unusable });
			warning(`${label} (${route.models.join(', ')}) is skipped: none of its models are available on this account.`);
			return;
		}
		// A route without a name is its model, so a second one that lands on the same model has nothing to add.
		const key = route.name ?? match.model.id;
		if (used.has(key)) {
			// A name can also be a model's id, and a pick could then mean either route.
			if (route.name || routes.some(other => other.route.name === key)) {
				skipped.push({ route, index, reason: 'sharedKey', key });
				warning(`${label} is skipped: \`${key}\` is the name of one route and the model of another.`);
			} else {
				merged.set(key, [...merged.get(key) ?? [], route]);
			}
			return;
		}
		used.add(key);
		if (match.reference !== route.models[0]) {
			warning(`${label} uses \`${match.reference}\` because \`${route.models[0]}\` is not available.`);
		}
		const supportedEfforts = supportedModelEfforts(match.model);
		const fixedEffort = router.effort === 'off' ? undefined : route.effort ?? (router.effort !== 'auto' ? router.effort : undefined);
		let effort: ModelRouterEffortLevel | undefined;
		if (fixedEffort) {
			if (supportedEfforts.includes(fixedEffort)) {
				effort = fixedEffort;
			} else if (supportedEfforts.length === 0) {
				warning(`${label}: ${match.model.name} has no reasoning effort setting, so effort \`${fixedEffort}\` is ignored.`);
			} else {
				warning(`${label}: ${match.model.name} doesn't support effort \`${fixedEffort}\`; it supports ${supportedEfforts.map(level => `\`${level}\``).join(', ')}.`);
			}
		}
		const hasContextChoice = modelContextSizes(match.model).length > 1;
		const contextSize = hasContextChoice ? route.contextSize ?? router.contextSize : undefined;
		// Only a route that asks for it itself is told; a router-wide setting applies where it can.
		if (route.contextSize === 'long' && !hasContextChoice) {
			warning(`${label}: ${match.model.name} has one context size, so \`context-size: long\` is ignored.`);
		}
		const retiring = readAgentModelNoticesMeta(match.model).warningText?.model_pending_deprecation;
		if (retiring) {
			warning(`${label}: ${match.model.name} is being retired. ${retiring} Add a newer model to its \`model\` list.`);
		}
		routes.push({ route, model: match.model, reference: match.reference, supportedEfforts, ...(effort ? { effort } : {}), ...(contextSize ? { contextSize } : {}), ...(retiring ? { retiring } : {}) });
	});
	if (router.contextSize === 'long' && routes.length > 0 && !routes.some(route => route.contextSize)) {
		warning('None of this router\'s models has a larger context size, so `context-size: long` is ignored.');
	}
	// Copilot Fusion as the fallback is one more to route between, where the account has it.
	const fusion = typeof router.fallback === 'string' ? models.find(model => model.id === AUTO_MODEL_ID && isAgentModelFusion(model) && model.policyState !== PolicyState.Disabled) : undefined;
	// A router written with one route never had anything to route between.
	if (routes.length <= 1 && router.routes.length > 1 && !fusion) {
		warning(`Only ${routes.length} of this router's models ${routes.length === 1 ? 'is' : 'are'} available, so there is nothing to route between.`);
	}
	const usable = merged.size === 0 ? routes : routes.map(route => route.route.name || !merged.has(route.model.id) ? route : { ...route, merged: merged.get(route.model.id) });
	const label = (route: IModelRouterRoute) => modelRouterRouteLabel(route, router.routes.indexOf(route));
	if (typeof router.fallback === 'string') {
		if (fusion) {
			// A level the account can't run it at is left to the runtime, which is said.
			const tier = modelRouterFusionFallbacks.find(candidate => candidate.fallback === router.fallback)?.tier;
			const fusionTier = tier && Object.values(fusion.configSchema?.properties ?? {}).some(setting => setting.enum?.includes(tier)) ? tier : undefined;
			if (!fusionTier) {
				warning(`\`${router.fallback}\` names a level of Copilot Fusion that is not available on this account, so Copilot Fusion runs at the level the service picks.`);
			}
			const route: IResolvedModelRoute = { route: { name: MODEL_ROUTER_FUSION_FALLBACK, models: [AUTO_MODEL_ID], when: FUSION_WHEN }, model: fusion, reference: AUTO_MODEL_ID, supportedEfforts: [], isFusion: true, ...(fusionTier ? { fusionTier } : {}) };
			return { routes: [...usable, route], fallback: route, diagnostics, skipped };
		}
		if (usable.length > 0) {
			warning(`Copilot Fusion is not available on this account, so ${label(usable[0].route).replace(/^R/, 'r')} is used when no route clearly fits.`);
		}
		return { routes: usable, fallback: usable.at(0), diagnostics, skipped };
	}
	const named = router.routes[router.fallback ?? 0] ?? router.routes[0];
	// A route without a name that landed on an earlier route's model is that route.
	let fallback = usable.find(route => route.route === named || route.merged?.includes(named));
	if (fallback) {
		if (router.fallback !== undefined && fallback.route !== named) {
			warning(`${label(named)} is the \`fallback\` and runs on the same model as ${label(fallback.route).replace(/^R/, 'r')}, whose settings and guidance are used when no route clearly fits. Give it a \`name\` to keep its own.`);
		}
	} else if (usable.length > 0) {
		fallback = usable[0];
		if (router.fallback !== undefined) {
			warning(`${label(named)} is the \`fallback\` and is skipped, so ${label(fallback.route).replace(/^R/, 'r')} is used when no route clearly fits.`);
		}
	}
	return { routes: usable, fallback, diagnostics, skipped };
}

/**
 * The routes of a router that this account can use, in the router's order, as its row in the
 * model picker describes them. A chat starts on `fallback` when none clearly fits, which is marked
 * unless it is the first.
 */
export function summarizeModelRouterRoutes(router: IModelRouter, routes: readonly IResolvedModelRoute[], fallback: IResolvedModelRoute | undefined = routes[0]): IAgentModelRouterRoute[] {
	// Effort is chosen along with the route, so a router with one usable route never chooses it.
	const choosesEffort = router.effort === 'auto' && routes.length > 1;
	return routes.map((resolved, index) => {
		const { route, model, effort, supportedEfforts, contextSize } = resolved;
		const contextTokens = contextSize ? modelContextSizeTokens(model, contextSize) : undefined;
		return {
			// Copilot Fusion is known by its own name, as a route without a name is by its model.
			...(route.name && !resolved.isFusion ? { name: route.name } : {}),
			model: model.name,
			modelId: model.id,
			// Copilot Fusion's `when` is the decision model's, not the user's.
			...(route.when && !resolved.isFusion ? { when: route.when } : {}),
			...(effort ? { effort } : choosesEffort && supportedEfforts.length ? { effort: 'auto' } : {}),
			// Copilot Fusion's High and Max levels read as an effort, as they do where it is picked.
			...(resolved.fusionTier === COPILOT_HYDRA_FUSION_MODEL_ID ? { effort: 'high' } : resolved.fusionTier === COPILOT_HYDRA_FUSION_MAX_MODEL_ID ? { effort: 'max' } : {}),
			...(contextTokens ? { contextTokens } : {}),
			...(resolved === fallback && index > 0 ? { fallback: true } : {}),
		};
	});
}

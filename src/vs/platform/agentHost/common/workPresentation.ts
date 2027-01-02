/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { extname } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { vArray, vBoolean, vNumber, vObj, vString, type ValidatorType } from '../../../base/common/validation.js';
import type { ToolDefinition } from './state/sessionState.js';

/**
 * A work presentation: what an agent hands back to the user at the end of a task so they can quickly
 * understand the problem, see the result, and decide how to continue. The agent sends it as the input
 * of the `present_work` server tool, which validates it with {@link parseWorkPresentation}. Clients show
 * the completed call in its place as a block of {@link WORK_PRESENTATION_LANGUAGE_ID}, with its media
 * mapped to their own URIs by {@link mapWorkPresentationMediaPaths}, so one renderer owns how it looks
 * and what its actions do.
 */

/** The language of the fenced code block that a client renders as a work presentation. */
export const WORK_PRESENTATION_LANGUAGE_ID = 'vscode-presentation';

export const WorkPresentationLimits = {
	sourceLength: 100_000,
	title: 160,
	text: 600,
	label: 48,
	prompt: 4_000,
	listItems: 8,
	media: 10,
	variants: 4,
	actions: 6,
	metrics: 8,
	openItems: 8,
	openItemOptions: 4,
	mermaid: 12_000,
	html: 64_000,
} as const;

export type WorkPresentationKind = 'fix' | 'feature' | 'performance' | 'refactor' | 'investigation' | 'variants' | 'other';
export type WorkPresentationMediaType = 'image' | 'video' | 'mermaid' | 'html';
export type WorkPresentationMediaRole = 'before' | 'after';
export type WorkPresentationTone = 'positive' | 'negative' | 'neutral';

/** The checks of an app test, which its recording shows one after the other, each from second `start` to `end`. */
const checksValidator = vArray(vObj({ title: vString(), passed: vBoolean(), start: vNumber(), end: vNumber(), expected: vString(), found: vString() }));
export type IWorkPresentationCheck = ValidatorType<typeof checksValidator>[number];

export interface IWorkPresentationMedia {
	readonly type: WorkPresentationMediaType;
	/** A few words naming the visual. Renderers derive one from the role or type when it is omitted. */
	readonly label?: string;
	readonly caption?: string;
	/**
	 * The image, video, or HTML file. The agent passes an absolute path or `file:` URI on the agent host;
	 * a client rewrites it to the URI it reads the file by.
	 */
	readonly path?: string;
	/** Mermaid source, or HTML for an `html` item without a path. */
	readonly source?: string;
	readonly role?: WorkPresentationMediaRole;
	readonly checks?: readonly IWorkPresentationCheck[];
}

export interface IWorkPresentationAction {
	readonly label: string;
	/** The message sent to the agent when the user chooses the action. */
	readonly prompt: string;
	readonly primary?: boolean;
}

export interface IWorkPresentationVariant {
	readonly id: string;
	readonly title: string;
	readonly summary?: string;
	readonly media: readonly IWorkPresentationMedia[];
	readonly action?: IWorkPresentationAction;
}

export interface IWorkPresentationMetric {
	readonly label: string;
	readonly before?: string;
	readonly after: string;
	readonly tone?: WorkPresentationTone;
}

/** Something the agent did not resolve, with options for the user to decide on. */
export interface IWorkPresentationOpenItem {
	readonly title: string;
	readonly detail?: string;
	readonly options: readonly IWorkPresentationAction[];
}

export interface IWorkPresentationIssue {
	readonly label: string;
	readonly url?: string;
}

export interface IWorkPresentation {
	readonly kind: WorkPresentationKind;
	readonly title: string;
	readonly issue?: IWorkPresentationIssue;
	readonly problem?: string;
	readonly solution: string;
	readonly changes: readonly string[];
	readonly media: readonly IWorkPresentationMedia[];
	readonly metrics: readonly IWorkPresentationMetric[];
	readonly variants: readonly IWorkPresentationVariant[];
	readonly openItems: readonly IWorkPresentationOpenItem[];
	readonly notes: readonly string[];
	readonly actions: readonly IWorkPresentationAction[];
}

export type WorkPresentationParseResult =
	| { readonly presentation: IWorkPresentation; readonly error?: undefined }
	| { readonly presentation?: undefined; readonly error: string };

const kinds: readonly WorkPresentationKind[] = ['fix', 'feature', 'performance', 'refactor', 'investigation', 'variants', 'other'];
const mediaTypes: readonly WorkPresentationMediaType[] = ['image', 'video', 'mermaid', 'html'];
const mediaRoles: readonly WorkPresentationMediaRole[] = ['before', 'after'];
const tones: readonly WorkPresentationTone[] = ['positive', 'negative', 'neutral'];

class WorkPresentationError extends Error { }

type JsonObject = { readonly [key: string]: unknown };

function isObject(value: unknown): value is JsonObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, field: string, maxLength: number, required: true): string;
function text(value: unknown, field: string, maxLength: number, required?: false): string | undefined;
function text(value: unknown, field: string, maxLength: number, required?: boolean): string | undefined {
	if (value === undefined || value === null || value === '') {
		if (required) {
			throw new WorkPresentationError(`"${field}" is required.`);
		}
		return undefined;
	}
	if (typeof value !== 'string' && typeof value !== 'number') {
		throw new WorkPresentationError(`"${field}" must be text.`);
	}
	const result = String(value).trim();
	if (result.length > maxLength) {
		throw new WorkPresentationError(`"${field}" is longer than ${maxLength} characters.`);
	}
	if (required && !result) {
		throw new WorkPresentationError(`"${field}" is required.`);
	}
	return result || undefined;
}

function oneOf<T extends string>(value: unknown, field: string, allowed: readonly T[]): T | undefined {
	if (value === undefined || value === null || value === '') {
		return undefined;
	}
	if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
		throw new WorkPresentationError(`"${field}" must be one of: ${allowed.join(', ')}.`);
	}
	return value as T;
}

function list<T>(value: unknown, field: string, maxItems: number, parse: (item: unknown, field: string) => T): T[] {
	if (value === undefined || value === null) {
		return [];
	}
	if (!Array.isArray(value)) {
		throw new WorkPresentationError(`"${field}" must be a list.`);
	}
	if (value.length > maxItems) {
		throw new WorkPresentationError(`"${field}" has more than ${maxItems} items.`);
	}
	return value.map((item, index) => parse(item, `${field}[${index}]`));
}

function object(value: unknown, field: string): JsonObject {
	if (!isObject(value)) {
		throw new WorkPresentationError(`"${field}" must be an object.`);
	}
	return value;
}

/** Whether a media path addresses a file on the agent host: an absolute path or a `file:` URI. */
export function isLocalMediaPath(path: string): boolean {
	return path.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(path) || /^file:\/\//i.test(path);
}

const mediaUriPattern = /^(?<scheme>[a-zA-Z][a-zA-Z0-9+.-]+):\/\//;
const webSchemes: ReadonlySet<string> = new Set(['http', 'https', 'ws', 'wss', 'ftp']);

/**
 * Whether a media path can be shown: a host path, or the URI a client maps it to. Web URLs are rejected
 * so a presentation never loads from the network.
 */
function isMediaResource(path: string): boolean {
	const scheme = mediaUriPattern.exec(path)?.groups?.scheme.toLowerCase();
	return isLocalMediaPath(path) || (scheme !== undefined && !webSchemes.has(scheme));
}

/** The resource of a media path: an absolute path becomes a `file:` URI, and a URI is parsed. */
export function toWorkPresentationMediaUri(path: string): URI {
	return mediaUriPattern.test(path) ? URI.parse(path) : URI.file(path);
}

const imageMimeTypes: Readonly<Record<string, string>> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.svg': 'image/svg+xml',
};

const videoMimeTypes: Readonly<Record<string, string>> = {
	'.mp4': 'video/mp4',
	'.m4v': 'video/mp4',
	'.webm': 'video/webm',
	'.mov': 'video/quicktime',
};

/** The MIME type of an image or video file a presentation can show, by its extension, or `undefined` for any other file. */
export function getWorkPresentationMediaMimeType(type: WorkPresentationMediaType, resource: URI): string | undefined {
	const types = type === 'image' ? imageMimeTypes : type === 'video' ? videoMimeTypes : undefined;
	const extension = extname(resource).toLowerCase();
	return types && Object.hasOwn(types, extension) ? types[extension] : undefined;
}

function parseMedia(value: unknown, field: string): IWorkPresentationMedia {
	const item = object(value, field);
	const type = oneOf(item.type, `${field}.type`, mediaTypes);
	if (!type) {
		throw new WorkPresentationError(`"${field}.type" is required.`);
	}
	const role = oneOf(item.role, `${field}.role`, mediaRoles);
	const path = text(item.path, `${field}.path`, 2_000);
	const source = text(item.source, `${field}.source`, type === 'html' ? WorkPresentationLimits.html : WorkPresentationLimits.mermaid);
	if ((type === 'image' || type === 'video') && !path) {
		throw new WorkPresentationError(`"${field}.path" is required for an ${type}.`);
	}
	if (type === 'mermaid' && !source) {
		throw new WorkPresentationError(`"${field}.source" is required for a mermaid diagram.`);
	}
	if (type === 'html' && !path && !source) {
		throw new WorkPresentationError(`"${field}" needs a "path" or a "source" for HTML.`);
	}
	if (path && !isMediaResource(path)) {
		throw new WorkPresentationError(`"${field}.path" must be an absolute local path or a file URI.`);
	}
	return {
		type,
		label: text(item.label, `${field}.label`, WorkPresentationLimits.label),
		caption: text(item.caption, `${field}.caption`, WorkPresentationLimits.text),
		path,
		source,
		role,
		checks: checksValidator.validate(item.checks).content,
	};
}

function parseAction(value: unknown, field: string): IWorkPresentationAction {
	const item = object(value, field);
	return {
		label: text(item.label, `${field}.label`, WorkPresentationLimits.label, true),
		prompt: text(item.prompt, `${field}.prompt`, WorkPresentationLimits.prompt, true),
		primary: item.primary === true || undefined,
	};
}

function parseVariant(value: unknown, field: string): IWorkPresentationVariant {
	const item = object(value, field);
	return {
		id: text(item.id, `${field}.id`, 16, true),
		title: text(item.title, `${field}.title`, WorkPresentationLimits.label, true),
		summary: text(item.summary, `${field}.summary`, WorkPresentationLimits.text),
		media: list(item.media, `${field}.media`, WorkPresentationLimits.media, parseMedia),
		action: item.action === undefined ? undefined : parseAction(item.action, `${field}.action`),
	};
}

function parseOpenItem(value: unknown, field: string): IWorkPresentationOpenItem {
	const item = object(value, field);
	const options = list(item.options, `${field}.options`, WorkPresentationLimits.openItemOptions, (option, optionField) => {
		const { label, prompt } = parseAction(option, optionField);
		return { label, prompt };
	});
	if (!options.length) {
		throw new WorkPresentationError(`"${field}.options" needs at least one option.`);
	}
	return {
		title: text(item.title, `${field}.title`, WorkPresentationLimits.title, true),
		detail: text(item.detail, `${field}.detail`, WorkPresentationLimits.text),
		options,
	};
}

function parseMetric(value: unknown, field: string): IWorkPresentationMetric {
	const item = object(value, field);
	return {
		label: text(item.label, `${field}.label`, WorkPresentationLimits.label, true),
		before: text(item.before, `${field}.before`, WorkPresentationLimits.label),
		after: text(item.after, `${field}.after`, WorkPresentationLimits.label, true),
		tone: oneOf(item.tone, `${field}.tone`, tones),
	};
}

function issueLabelFromUrl(url: string): string {
	const match = /\/(?:issues|pull)\/(?<number>\d+)/.exec(url);
	return match?.groups ? `#${match.groups.number}` : url;
}

function parseIssue(value: unknown): IWorkPresentationIssue | undefined {
	if (value === undefined || value === null) {
		return undefined;
	}
	if (typeof value === 'string') {
		return /^https:\/\//i.test(value)
			? { label: issueLabelFromUrl(value), url: value }
			: { label: text(value, 'issue', WorkPresentationLimits.title, true) };
	}
	const item = object(value, 'issue');
	const url = text(item.url, 'issue.url', 2_000);
	if (url && !/^https:\/\//i.test(url)) {
		throw new WorkPresentationError('"issue.url" must be an https URL.');
	}
	const title = text(item.title, 'issue.title', WorkPresentationLimits.title);
	const number = text(item.number, 'issue.number', 16);
	const label = [number ? `#${number.replace(/^#/, '')}` : undefined, title].filter(Boolean).join(' ') || (url ? issueLabelFromUrl(url) : undefined);
	if (!label) {
		throw new WorkPresentationError('"issue" needs a "title", "number", or "url".');
	}
	return { label, url };
}

function stringItem(maxLength: number) {
	return (value: unknown, field: string) => text(value, field, maxLength, true);
}

/** Parses and validates the JSON source of a presentation block. */
export function parseWorkPresentation(source: string): WorkPresentationParseResult {
	if (source.length > WorkPresentationLimits.sourceLength) {
		return { error: `The presentation is longer than ${WorkPresentationLimits.sourceLength} characters.` };
	}
	let json: unknown;
	try {
		json = JSON.parse(source);
	} catch (error) {
		return { error: `The presentation is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
	}
	try {
		const root = object(json, 'presentation');
		const variants = list(root.variants, 'variants', WorkPresentationLimits.variants, parseVariant);
		return {
			presentation: {
				kind: oneOf(root.kind, 'kind', kinds) ?? (variants.length ? 'variants' : 'other'),
				title: text(root.title, 'title', WorkPresentationLimits.title, true),
				issue: parseIssue(root.issue),
				problem: text(root.problem, 'problem', WorkPresentationLimits.text),
				solution: text(root.solution ?? root.summary, 'solution', WorkPresentationLimits.text, true),
				changes: list(root.changes, 'changes', WorkPresentationLimits.listItems, stringItem(WorkPresentationLimits.text)),
				media: list(root.media, 'media', WorkPresentationLimits.media, parseMedia),
				metrics: list(root.metrics, 'metrics', WorkPresentationLimits.metrics, parseMetric),
				variants,
				openItems: list(root.openItems, 'openItems', WorkPresentationLimits.openItems, parseOpenItem),
				notes: list(root.notes, 'notes', WorkPresentationLimits.listItems, stringItem(WorkPresentationLimits.text)),
				actions: list(root.actions, 'actions', WorkPresentationLimits.actions, parseAction),
			}
		};
	} catch (error) {
		if (error instanceof WorkPresentationError) {
			return { error: error.message };
		}
		throw error;
	}
}

const openItemsMessageHeading = 'My decisions on the open items:';
const openItemUndecided = 'No decision yet.';

/**
 * The message that sends the user's decisions on a presentation's open items at once: the option they chose
 * for each item, by index, and the items they left undecided.
 */
export function toWorkPresentationDecisionsMessage(presentation: IWorkPresentation, choices: readonly (number | undefined)[]): string {
	return [openItemsMessageHeading, ...presentation.openItems.map((item, index) => {
		const choice = choices[index];
		return `${index + 1}. ${item.title}: ${choice === undefined ? openItemUndecided : item.options[choice].prompt}`;
	})].join('\n');
}

/** The choices in a message from {@link toWorkPresentationDecisionsMessage}, or `undefined` when it is not one. */
export function parseWorkPresentationDecisionsMessage(presentation: IWorkPresentation, message: string): (number | undefined)[] | undefined {
	const text = message.trim();
	const items = presentation.openItems;
	if (!items.length || !text.startsWith(openItemsMessageHeading)) {
		return undefined;
	}
	// Each answer must end where the next item starts, so an option whose prompt begins another's is not mistaken for it.
	const prefix = (index: number) => `${index + 1}. ${items[index].title}: `;
	return items.map((item, index) => {
		const choice = item.options.findIndex(option => {
			const answer = prefix(index) + option.prompt;
			return index + 1 < items.length ? text.includes(`${answer}\n${prefix(index + 1)}`) : text.endsWith(answer);
		});
		return choice >= 0 ? choice : undefined;
	});
}

/** Every visual a presentation shows, including those of its variants. */
export function getAllWorkPresentationMedia(presentation: IWorkPresentation): readonly IWorkPresentationMedia[] {
	return [...presentation.media, ...presentation.variants.flatMap(variant => variant.media)];
}

/**
 * Rewrites the host paths of a presentation's media with {@link mapResource}, such as from the agent
 * host's file system to the URI a client reads the file by. Everything else, including input that is not
 * a presentation, is kept for the renderer to validate.
 */
export function mapWorkPresentationMediaPaths(json: string, mapResource: (resource: URI) => URI): string {
	let root: unknown;
	try {
		root = JSON.parse(json);
	} catch {
		return json;
	}
	if (!isObject(root)) {
		return json;
	}
	const mapMedia = (media: unknown) => Array.isArray(media) ? media.map(item => {
		const path = isObject(item) && typeof item.path === 'string' ? item.path.trim() : undefined;
		if (!isObject(item) || !path || !isLocalMediaPath(path)) {
			return item;
		}
		return { ...item, path: mapResource(toWorkPresentationMediaUri(path)).toString() };
	}) : media;
	const variants = root.variants;
	return JSON.stringify({
		...root,
		media: mapMedia(root.media),
		variants: Array.isArray(variants) ? variants.map(variant => isObject(variant) ? { ...variant, media: mapMedia(variant.media) } : variant) : variants,
	}, undefined, 2);
}

/**
 * Wraps a presentation's JSON in a closed fence of {@link WORK_PRESENTATION_LANGUAGE_ID}. The fence is
 * longer than any backtick run in the JSON, so text such as a Mermaid diagram can never close it early.
 */
export function toWorkPresentationMarkdown(json: string): string {
	const longestRun = Math.max(0, ...[...json.matchAll(/`+/g)].map(match => match[0].length));
	const fence = '`'.repeat(Math.max(3, longestRun + 1));
	return `${fence}${WORK_PRESENTATION_LANGUAGE_ID}\n${json}\n${fence}`;
}

const mediaInputSchema = {
	type: 'object',
	properties: {
		type: {
			type: 'string',
			enum: [...mediaTypes],
			description: '`image` and `video` need `path`; `mermaid` needs `source`; `html` needs the `path` of a script-free HTML file or the HTML in `source`.',
		},
		path: { type: 'string', description: 'Absolute local path of a file you created: PNG, JPEG, GIF, WebP or SVG for images, MP4 (H.264) or WebM for videos.' },
		source: { type: 'string', description: 'The Mermaid diagram, or the HTML of an `html` item without a `path`.' },
		role: { type: 'string', enum: [...mediaRoles], description: 'Marks the state before or after the change. Give both for a fix, so the user can compare them side by side.' },
		label: { type: 'string', description: 'A few words, such as "Before" or "Call graph".' },
		caption: { type: 'string', description: 'One sentence about what to look for.' },
	},
	required: ['type'],
};

const actionInputSchema = {
	type: 'object',
	properties: {
		label: { type: 'string', description: 'Button text in title case, such as "Create PR".' },
		prompt: { type: 'string', description: 'The message you receive as the user\'s next message when they choose this action. Write it as an instruction you can act on directly.' },
		primary: { type: 'boolean', description: 'Marks the recommended next step.' },
	},
	required: ['label', 'prompt'],
};

/** The input schema of the `present_work` tool. {@link parseWorkPresentation} is the authoritative validation. */
export const workPresentationInputSchema: NonNullable<ToolDefinition['inputSchema']> = {
	type: 'object',
	properties: {
		kind: { type: 'string', enum: [...kinds], description: 'What kind of work this is. Inferred as `variants` when `variants` is given.' },
		title: { type: 'string', description: 'What is now true, in under 10 words.' },
		issue: {
			type: 'object',
			description: 'The issue this work addresses.',
			properties: {
				number: { type: 'integer' },
				title: { type: 'string' },
				url: { type: 'string', description: 'An https URL.' },
			},
		},
		problem: { type: 'string', description: 'One sentence: what was wrong or missing, in user terms.' },
		solution: { type: 'string', description: 'One sentence: what you changed or found.' },
		media: { type: 'array', maxItems: WorkPresentationLimits.media, items: mediaInputSchema, description: 'Recordings, screenshots, diagrams and reports, in the order to show them.' },
		variants: {
			type: 'array',
			maxItems: WorkPresentationLimits.variants,
			description: 'Alternatives for the user to choose from. Each gets a "Use <id>" button unless it has an `action`.',
			items: {
				type: 'object',
				properties: {
					id: { type: 'string', description: 'A short identifier, such as "A".' },
					title: { type: 'string' },
					summary: { type: 'string', description: 'One sentence on its trade-off.' },
					media: { type: 'array', items: mediaInputSchema },
					action: actionInputSchema,
				},
				required: ['id', 'title'],
			},
		},
		metrics: {
			type: 'array',
			maxItems: WorkPresentationLimits.metrics,
			description: 'Measured values, with units, such as "840 ms".',
			items: {
				type: 'object',
				properties: {
					label: { type: 'string' },
					before: { type: 'string' },
					after: { type: 'string' },
					tone: { type: 'string', enum: [...tones], description: 'Whether the change is an improvement (`positive`) or a regression (`negative`).' },
				},
				required: ['label', 'after'],
			},
		},
		openItems: {
			type: 'array',
			maxItems: WorkPresentationLimits.openItems,
			description: 'What you did not resolve and the user has to decide, such as a related problem you found but did not fix. Each item gets its own options. The user picks one option per item, or none, and sends all choices as one message that lists each item\'s `title` with the chosen option\'s `prompt`.',
			items: {
				type: 'object',
				properties: {
					title: { type: 'string', description: 'The item in a few words, such as "Scrollbar flickers on Linux".' },
					detail: { type: 'string', description: 'One sentence of context, only if the title is not enough.' },
					options: {
						type: 'array',
						minItems: 1,
						maxItems: WorkPresentationLimits.openItemOptions,
						description: 'Usually 2 or 3 choices, such as fixing it now, filing an issue, or leaving it.',
						items: {
							type: 'object',
							properties: {
								label: { type: 'string', description: 'Button text in title case, such as "Fix Now".' },
								prompt: { type: 'string', description: 'What you will do when the user chooses this, written as an instruction you can act on directly.' },
							},
							required: ['label', 'prompt'],
						},
					},
				},
				required: ['title', 'options'],
			},
		},
		changes: { type: 'array', maxItems: WorkPresentationLimits.listItems, items: { type: 'string' }, description: 'Short bullets of what changed.' },
		notes: { type: 'array', maxItems: WorkPresentationLimits.listItems, items: { type: 'string' }, description: 'Only what should change the user\'s decision, such as a part that is unfinished or a known regression. Do not report what you tested.' },
		actions: { type: 'array', maxItems: WorkPresentationLimits.actions, items: actionInputSchema, description: 'The next steps you expect the user to choose from, usually 2 to 4.' },
	},
	required: ['title', 'solution'],
};

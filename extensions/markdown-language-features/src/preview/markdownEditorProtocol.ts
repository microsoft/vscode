/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { defineInterface, notificationType, requestType, type InterfaceClient } from '@vscode/hubrpc';
import * as z from 'zod/mini';

const offset = z.int().check(z.nonnegative());
const range = z.object({ start: offset, endExclusive: offset });
/**
 * Identifies the text that offsets refer to, as the `ContentVersion` of the
 * `@vscode/web-editors` session that syncs the text. The receiver maps the
 * offsets into its current text, or ignores them if it cannot.
 */
const version = z.object({ serverRevision: offset, clientRevision: offset });
export const DEFAULT_MARKDOWN_EDITOR_ZOOM_PERCENT = 100;
export const MIN_MARKDOWN_EDITOR_ZOOM_PERCENT = 25;
export const MAX_MARKDOWN_EDITOR_ZOOM_PERCENT = 400;
export const MARKDOWN_EDITOR_ZOOM_STEP_PERCENT = 10;

export function clampMarkdownEditorZoomPercent(percent: number): number {
	if (!Number.isFinite(percent)) {
		return DEFAULT_MARKDOWN_EDITOR_ZOOM_PERCENT;
	}
	return Math.max(MIN_MARKDOWN_EDITOR_ZOOM_PERCENT, Math.min(MAX_MARKDOWN_EDITOR_ZOOM_PERCENT, Math.round(percent)));
}

export function stepMarkdownEditorZoomDelta(configured: number, currentDelta: number, step: number): number {
	const current = clampMarkdownEditorZoomPercent(configured + currentDelta);
	const next = clampMarkdownEditorZoomPercent(current + step);
	return next === current ? currentDelta : next - configured;
}

const editorConfiguration = z.object({
	highlightActiveBlock: z.boolean(),
	insertActionsEnabled: z.boolean(),
	renderWhitespace: z.boolean(),
	/** The line break the document uses, which the editor should insert. */
	lineBreak: z.enum(['\n', '\r\n']),
	zoomPercent: z.number(),
	/** Whether the underlying file or editor input is read-only. */
	documentReadonly: z.boolean(),
	fontFamily: z.optional(z.string()),
	fontSize: z.optional(z.number()),
	lineHeight: z.optional(z.number()),
});
const selection = z.object({ anchor: offset, active: offset });
/** An action of a comment thread or comment, which the extension host runs. */
const commentAction = z.object({
	id: z.string(),
	label: z.string(),
	/** A codicon id. */
	icon: z.optional(z.string()),
	inline: z.boolean(),
	enabled: z.boolean(),
});
const commentReaction = z.object({
	label: z.string(),
	/** A URI that the webview can load. */
	icon: z.optional(z.string()),
	count: z.int(),
	hasReacted: z.boolean(),
	toggleActionId: z.optional(z.string()),
});
const comment = z.object({
	id: z.string(),
	/** Markdown. */
	body: z.string(),
	/** The body rendered to sanitized HTML by the workbench. */
	renderedBody: z.string(),
	/** Opens a link of the rendered body; run with the link's `data-href` as text. */
	openLinkActionId: z.string(),
	author: z.string(),
	/** A URI that the webview can load. */
	authorIcon: z.optional(z.string()),
	/** An ISO 8601 date. */
	timestamp: z.optional(z.string()),
	actions: z.readonly(z.array(commentAction)),
	/** Set while the comment is edited: the actions that end the edit, which take the edited text. */
	editActions: z.optional(z.readonly(z.array(commentAction))),
	reactions: z.readonly(z.array(commentReaction)),
	reactionPicker: z.readonly(z.array(commentReaction)),
});
const commentThread = z.extend(range, {
	id: z.string(),
	label: z.optional(z.string()),
	state: z.optional(z.enum(['unresolved', 'resolved'])),
	collapsed: z.boolean(),
	comments: z.readonly(z.array(comment)),
	actions: z.readonly(z.array(commentAction)),
	/** The actions of the reply box, which take its text. Empty when the thread can't be replied to. */
	replyActions: z.readonly(z.array(commentAction)),
});
export const navigationState = z.object({
	version,
	revision: offset,
	selection: z.optional(selection),
	scrollTop: z.number().check(z.nonnegative()),
});
const diagnostic = z.extend(range, {
	message: z.string(),
	severity: z.enum(['error', 'warning', 'info', 'hint']),
	source: z.optional(z.string()),
	code: z.optional(z.string()),
	codeTarget: z.optional(z.string()),
});
const completion = z.object({
	id: z.string(),
	label: z.string(),
	detail: z.optional(z.string()),
	type: z.optional(z.string()),
	unsupported: z.optional(z.string()),
	highlightLength: z.optional(offset),
});
const sandbox = z.object({
	forms: z.optional(z.boolean()),
	downloads: z.optional(z.boolean()),
	pointerLock: z.optional(z.boolean()),
	clipboardWrite: z.optional(z.boolean()),
});
export const codeBlockEditorPresentation = z.object({
	resizable: z.optional(z.boolean()),
	fullWidth: z.optional(z.boolean()),
	fullView: z.optional(z.boolean()),
	minHeight: z.optional(z.number().check(z.positive(), z.maximum(10_000))),
	maxAutomaticHeight: z.optional(z.number().check(z.positive(), z.maximum(10_000))),
});

export function mergeCodeBlockEditorPresentation(
	contributed: ResolvedCodeBlockEditor['presentation'],
	resolved: ResolvedCodeBlockEditor['presentation'],
): ResolvedCodeBlockEditor['presentation'] {
	if (!contributed) {
		return resolved;
	}
	if (!resolved) {
		return contributed;
	}
	return {
		resizable: resolved.resizable ?? contributed.resizable,
		fullWidth: resolved.fullWidth ?? contributed.fullWidth,
		fullView: resolved.fullView ?? contributed.fullView,
		minHeight: resolved.minHeight ?? contributed.minHeight,
		maxAutomaticHeight: resolved.maxAutomaticHeight ?? contributed.maxAutomaticHeight,
	};
}

const resolvedCodeBlockEditor = z.object({
	cacheKey: z.optional(z.string()),
	html: z.string(),
	runtimeKey: z.string().check(z.minLength(1)),
	resourceBaseUrl: z.optional(z.string()),
	hostTransport: z.optional(z.boolean()),
	contentType: z.enum(['text', 'json']),
	initialHeight: z.optional(z.number().check(z.positive())),
	presentation: z.optional(codeBlockEditorPresentation),
	sandbox: z.optional(sandbox),
});
export const codeBlockEditorInsertAction = z.object({
	label: z.optional(z.string().check(z.minLength(1))),
	content: z.optional(z.string()),
});
export const codeBlockEditorInsertActions = z.readonly(z.array(codeBlockEditorInsertAction));

export interface ContributedBlockInsertAction {
	readonly id: 'drawio' | 'contributed';
	readonly label: string;
	readonly text: string;
	readonly cursorOffset: number;
}

export function collectExtraBlockInsertActions(
	providers: readonly CodeBlockEditorProviderDefinition[],
): readonly ContributedBlockInsertAction[] {
	const seen = new Set<string>(['mermaid', 'widget:task-progress']);
	const actions: ContributedBlockInsertAction[] = [];
	for (const provider of providers) {
		const language = provider.selector.language;
		if (!language || seen.has(language) || !provider.insertActions?.length) {
			continue;
		}
		seen.add(language);
		for (const entry of provider.insertActions) {
			const label = entry.label ?? formatCodeBlockEditorLabel(language);
			// Place the caret on a new line after the closing fence so the embedded editor renders immediately.
			const text = entry.content !== undefined
				? `\`\`\`${language}\n${entry.content}\n\`\`\`\n`
				: `\`\`\`${language}\n\n\`\`\`\n`;
			actions.push({
				id: language === 'drawio' ? 'drawio' : 'contributed',
				label,
				text,
				cursorOffset: text.length,
			});
		}
	}
	return actions;
}

function formatCodeBlockEditorLabel(language: string): string {
	const normalized = language.toLowerCase();
	if (normalized === 'drawio') {
		return 'Draw.io';
	}
	return language
		.split(/[-_:/]+/)
		.filter(Boolean)
		.map(part => part.charAt(0).toUpperCase() + part.slice(1))
		.join(' ');
}

const codeBlockEditorProvider = z.object({
	id: z.string(),
	selector: z.union([
		z.object({ language: z.string(), languagePrefix: z.optional(z.never()) }),
		z.object({ language: z.optional(z.never()), languagePrefix: z.string() }),
	]),
	source: z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('static'), descriptor: resolvedCodeBlockEditor }),
		z.object({ kind: z.literal('exportApi') }),
	]),
	insertActions: z.optional(codeBlockEditorInsertActions),
});
const highlightResult = z.object({
	tokens: z.readonly(z.array(z.object({ length: offset, foreground: offset, fontStyle: offset }))),
	colorMap: z.readonly(z.array(z.string())),
});
const linkStatus = z.object({
	kind: z.enum(['neutral', 'pending', 'success', 'warning', 'error', 'open', 'closed', 'merged', 'draft', 'notPlanned']),
	label: z.string(),
});
const richLinkPresentationUpdate = z.object({
	subscriptionId: z.string(),
	presentation: z.optional(z.object({
		kind: z.enum(['resource', 'issue', 'pullRequest', 'commit', 'file', 'folder', 'session', 'repository', 'branch']),
		title: z.optional(z.string()),
		detail: z.optional(z.string()),
		reference: z.optional(z.string()),
		tooltip: z.optional(z.string()),
		ariaLabel: z.optional(z.string()),
		status: z.optional(linkStatus),
		secondaryStatus: z.optional(linkStatus),
		changes: z.optional(z.object({ insertions: offset, deletions: offset })),
		isLoading: z.optional(z.boolean()),
	})),
});
const richLinkSubscriptions = z.object({
	subscribe: z.readonly(z.array(z.object({ subscriptionId: z.string(), href: z.string() }))),
	unsubscribe: z.readonly(z.array(z.string())),
});
const runtime = z.object({ runtimeId: z.string() });
// The nested editor owns its protocol. Only its routing and lifetime belong to this bridge.
const runtimeMessage = z.extend(runtime, { message: z.unknown() });

const undoEditHint = z.object({
	kind: z.enum(['break', 'isolated', 'deleteBackward', 'deleteForward']),
	version: z.optional(version),
	offset: z.optional(offset),
	length: z.optional(offset),
});

const insertActionTelemetry = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('opened'), trigger: z.enum(['button', 'shortcut']) }),
	z.object({ kind: z.literal('executed'), trigger: z.enum(['button', 'shortcut']), actionId: z.string() }),
]);

export const markdownEditorHost = defineInterface({ id: 'markdown.editor.host' }, {
	ready: requestType(z.object({}), z.void()),
	history: requestType(z.object({ command: z.enum(['undo', 'redo']) }), z.void()),
	undoEditHint: notificationType(undoEditHint),
	openLink: requestType(z.object({ href: z.string(), openToSide: z.optional(z.boolean()), middleClick: z.optional(z.boolean()) }), z.void()),
	setReadonly: requestType(z.object({ readonly: z.boolean() }), z.void()),
	editorFocusChanged: requestType(z.object({ focused: z.boolean() }), z.void()),
	selectionChanged: requestType(z.object({ version, selection: z.optional(selection) }), z.void()),
	richLinkSubscriptions: notificationType(richLinkSubscriptions),
	resolveCodeBlockEditor: requestType(z.object({ providerId: z.string(), language: z.string() }), z.object({ descriptor: z.optional(resolvedCodeBlockEditor) })),
	createCodeBlockEditorHostTransport: requestType(z.extend(runtime, { providerId: z.string(), runtimeKey: z.string() }), z.void()),
	codeBlockEditorHostTransportMessage: requestType(runtimeMessage, z.void()),
	disposeCodeBlockEditorHostTransport: requestType(runtime, z.void()),
	codeBlockEditorDiagnostic: notificationType(z.object({ message: z.string() })),
	addComment: requestType(z.extend(range, { text: z.string(), version }), z.void()),
	runCommentAction: requestType(z.object({ actionId: z.string(), text: z.optional(z.string()) }), z.void()),
	highlight: requestType(z.object({ source: z.string(), languageId: z.string() }), highlightResult),
	prepareRename: requestType(z.object({ requestId: offset, offset, version }), z.extend(range, { placeholder: z.string(), version })),
	rename: requestType(z.object({ requestId: offset, newName: z.string() }), z.void()),
	cancelRename: requestType(z.object({ requestId: offset }), z.void()),
	getDiagnostics: requestType(z.object({}), z.object({ version: z.optional(version), items: z.array(diagnostic) })),
	completions: requestType(z.object({ requestId: offset, offset, version, automatic: z.boolean() }), z.object({ items: z.array(completion), incomplete: z.boolean() })),
	acceptCompletion: requestType(z.object({ requestId: offset, id: z.string() }), z.object({ offset: z.optional(offset), version: z.optional(version), retrigger: z.boolean(), warning: z.optional(z.string()) })),
	cancelCompletions: requestType(z.object({ requestId: offset }), z.void()),
	pasteImages: requestType(z.extend(range, {
		version,
		images: z.array(z.object({ id: z.string(), name: z.string(), mime: z.string(), size: offset })),
	}), z.object({ offset: z.optional(offset), version: z.optional(version) })),
	insertActionTelemetry: notificationType(insertActionTelemetry),
});

export const markdownEditorRenderer = defineInterface({ id: 'markdown.editor.renderer' }, {
	readClipboardMedia: requestType(z.object({ id: z.string(), offset, length: offset }), z.object({ base64: z.string() })),
	configurationChanged: notificationType(editorConfiguration),
	diagnosticsChanged: requestType(z.object({}), z.void()),
	codeBlockEditorProviders: notificationType(z.object({ codeBlockEditorProviders: z.readonly(z.array(codeBlockEditorProvider)) })),
	codeBlockEditorHostTransportMessage: requestType(runtimeMessage, z.void()),
	gutterMarkers: notificationType(z.object({
		version,
		markers: z.readonly(z.array(z.extend(range, { type: z.enum(['added', 'modified', 'deleted']) }))),
	})),
	comments: notificationType(z.object({
		version,
		threads: z.readonly(z.array(commentThread)),
		canCreateThread: z.boolean(),
	})),
	revealCommentThread: notificationType(z.object({ id: z.string() })),
	revealLinkTarget: requestType(z.extend(range, { selectionStart: offset, version }), z.void()),
	captureNavigationState: requestType(z.object({}), navigationState),
	revealRange: requestType(z.extend(range, {
		version,
		revision: offset,
		selection: z.optional(selection),
		preserveFocus: z.boolean(),
	}), z.void()),
	restoreNavigationState: requestType(navigationState, z.void()),
	command: requestType(z.object({ command: z.string() }), z.void()),
	highlightThemeChanged: notificationType(z.object({})),
	richLinkPresentations: notificationType(z.object({ presentations: z.readonly(z.array(richLinkPresentationUpdate)) })),
});

export type MarkdownEditorHost = InterfaceClient<typeof markdownEditorHost>;
export type MarkdownEditorRenderer = InterfaceClient<typeof markdownEditorRenderer>;
export type MarkdownEditorVersion = z.infer<typeof version>;
export type MarkdownEditorConfiguration = z.infer<typeof editorConfiguration>;
export type MarkdownEditorCommentThread = z.infer<typeof commentThread>;
export type MarkdownEditorComment = z.infer<typeof comment>;
export type MarkdownEditorCommentAction = z.infer<typeof commentAction>;
export type MarkdownEditorCommentReaction = z.infer<typeof commentReaction>;
export type CodeBlockEditorProviderDefinition = z.infer<typeof codeBlockEditorProvider>;
export type ResolvedCodeBlockEditor = z.infer<typeof resolvedCodeBlockEditor>;
export type HighlightResult = z.infer<typeof highlightResult>;
export type RichLinkPresentationUpdate = z.infer<typeof richLinkPresentationUpdate>;
export type RichLinkSubscriptions = z.infer<typeof richLinkSubscriptions>;
export type MarkdownDiagnostic = z.infer<typeof diagnostic>;
export type MarkdownCompletion = z.infer<typeof completion>;
export type UndoEditHintMessage = z.infer<typeof undoEditHint>;
export type UndoEditHint = UndoEditHintMessage['kind'];
export type MarkdownNavigationState = z.infer<typeof navigationState>;

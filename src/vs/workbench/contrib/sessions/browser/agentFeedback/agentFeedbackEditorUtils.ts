/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ResourceMap, ResourceSet } from '../../../../../base/common/map.js';
import { Schemas } from '../../../../../base/common/network.js';
import { derived, IReader, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { isDefined } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICodeEditor, IDiffEditor, IOverlayWidgetPosition } from '../../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import { IPosition } from '../../../../../editor/common/core/position.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { localize } from '../../../../../nls.js';
import { DetailedLineRangeMapping } from '../../../../../editor/common/diff/rangeMapping.js';
import { EditorResourceAccessor, isDiffEditorInput, SideBySideEditor } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { MultiDiffEditorInput } from '../../../multiDiffEditor/browser/multiDiffEditorInput.js';
import { ISessionFileChange, IGitHubPullRequestRef } from '../../../../services/sessions/common/session.js';
import { SessionChangesEditorInput } from '../../../sessionChanges/browser/sessionChangesEditorInput.js';
import { AGENT_FEEDBACK_NEW_SESSION_RESOURCE, type IAgentFeedbackService, IAgentFeedbackContext } from '../agentFeedback.js';
import { isIChatSessionFileChange2 } from '../../../../common/chatSessionFileChange.js';
import { type IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { type ICodeReviewService } from '../codeReviewService.js';

export const AGENTS_WINDOW_PR_COMMENTS_SETTING = 'chat.experimental.agentsWindowPRComments';

/** Whether editor windows offer agent feedback on the files that the chat they show changed. */
export const EDITOR_WINDOW_AGENT_FEEDBACK_SETTING = 'chat.experimental.agentFeedback.enabled';

/**
 * The pull requests that a comment on a file of a session can be added to as a review comment, rather than as agent
 * feedback. None unless {@link AGENTS_WINDOW_PR_COMMENTS_SETTING} offers pull request comments.
 */
export function getPRCommentPullRequests(
	configurationService: IConfigurationService,
	codeReviewService: ICodeReviewService,
	sessionResource: URI,
	resource: URI,
): readonly IGitHubPullRequestRef[] {
	if (configurationService.getValue<boolean>(AGENTS_WINDOW_PR_COMMENTS_SETTING) !== true) {
		return [];
	}
	return codeReviewService.getPRReviewCommentPullRequests(sessionResource, resource);
}

/** The empty model that stands in for a missing side of a multi-diff. */
export function isSyntheticDiffResource(resource: URI): boolean {
	return resource.scheme === Schemas.inMemory && resource.path.startsWith('/synthetic/');
}

/** Index open diffs, including background tabs. A null target excludes the original side of a non-deletion. */
export function observeDiffFiles(editorService: IEditorService) {
	const editorsChanged = observableSignalFromEvent(editorService, editorService.onDidEditorsChange);
	return derived(editorService, reader => {
		editorsChanged.read(reader);
		const files = new ResourceMap<URI | null>();
		const addDiff = (original: URI | undefined, modified: URI | undefined, file?: URI) => {
			if (original && modified && !isSyntheticDiffResource(modified) && !isEqual(original, modified) && !files.has(original)) {
				files.set(original, null);
			}
			const target = modified ?? original;
			if (target && file) {
				files.set(target, file);
			}
		};
		for (const input of editorService.editors) {
			if (isDiffEditorInput(input)) {
				addDiff(input.original.resource, input.modified.resource);
			} else if (input instanceof SessionChangesEditorInput || input instanceof MultiDiffEditorInput) {
				for (const item of getMultiDiffResources(input, reader)) {
					addDiff(item.originalUri, item.modifiedUri, item.goToFileUri);
				}
			}
		}
		return files;
	});
}

/** The files that a change is of: the file, and the original and modified sides of its diff. */
export function getChangeResources(change: ISessionFileChange): URI[] {
	const resources = isIChatSessionFileChange2(change)
		? [change.uri, change.originalUri, change.modifiedUri]
		: [change.modifiedUri, change.originalUri];
	return resources.filter(isDefined);
}

/**
 * The session that feedback being written on a file goes to, as the file's feedback session changes to `sessionResource`
 * from `draftSessionResource`, the one it had as the feedback was started: still that one, such as when an editor window
 * shows another chat that changed the file. Feedback for a new session goes with the session it becomes, and none goes
 * anywhere while the file has no feedback session, such as when feedback is turned off.
 */
export function getDraftFeedbackSessionResource(sessionResource: URI | undefined, draftSessionResource: URI | undefined): URI | undefined {
	return sessionResource && draftSessionResource && !isEqual(draftSessionResource, AGENT_FEEDBACK_NEW_SESSION_RESOURCE) ? draftSessionResource : sessionResource;
}

/**
 * What adding a comment on a file is called: feedback when the file's session has changes for the agent to act on, and
 * otherwise a comment.
 */
export function getAddFeedbackLabel(agentFeedbackService: IAgentFeedbackService, resource: URI): string {
	const session = agentFeedbackService.getSessionForFile(resource);
	const hasChanges = !!session && agentFeedbackService.getChatChanges(session.resource).length > 0;
	return hasChanges
		? localize('agentFeedback.addFeedback', "Add Feedback")
		: localize('agentFeedback.addComment', "Add Comment");
}

/**
 * Where an overlay widget about a selection goes in an editor: next to the line of the selection's anchor position,
 * below it when that is preferred and the widget fits, and otherwise above it. `null` when the anchor position is not
 * in view.
 */
export function getSelectionOverlayWidgetPosition(editor: ICodeEditor, anchorPosition: IPosition, preferBelow: boolean, widgetWidth: number, widgetHeight: number): IOverlayWidgetPosition | null {
	const scrolledPosition = editor.getScrolledVisiblePosition(anchorPosition);
	if (!scrolledPosition) {
		return null;
	}

	const lineHeight = editor.getOption(EditorOption.lineHeight);
	const layoutInfo = editor.getLayoutInfo();

	// Compute vertical position, flipping if out of bounds
	let top: number;
	if (preferBelow) {
		// Cursor at end (bottom) of selection → prefer below the cursor line
		top = scrolledPosition.top + lineHeight;
		if (top + widgetHeight > layoutInfo.height) {
			// Not enough space below → place above the cursor line
			top = scrolledPosition.top - widgetHeight;
		}
	} else {
		// Cursor at start (top) of selection → prefer above the cursor line
		top = scrolledPosition.top - widgetHeight;
		if (top < 0) {
			// Not enough space above → place below the cursor line
			top = scrolledPosition.top + lineHeight;
		}
	}

	// Clamp vertical position within editor bounds
	top = Math.max(0, Math.min(top, layoutInfo.height - widgetHeight));

	// Clamp horizontal position so the widget stays within the editor and
	// never renders on top of the line numbers/glyph margin (content left).
	// When the editor is scrolled horizontally the cursor position can fall
	// behind the content area, so stick the widget to the content left edge.
	// Guard that the left edge (content left) never exceeds the right-most
	// valid position, otherwise the widget would overflow the editor's right
	// edge on very narrow editors or with a wide widget.
	const minLeft = layoutInfo.contentLeft;
	const maxLeft = Math.max(minLeft, layoutInfo.width - widgetWidth);
	const left = Math.max(minLeft, Math.min(scrolledPosition.left, maxLeft));

	return { preference: { top, left } };
}

export function changeMatchesResource(change: ISessionFileChange, resourceUri: URI): boolean {
	return getChangeResources(change).some(resource => isEqual(resource, resourceUri));
}

export function isFeedbackAnchorOutdated(model: ITextModel, range: IRange, codeSelection: string | undefined): boolean {
	return !Range.equalsRange(model.validateRange(range), range)
		|| (codeSelection !== undefined && model.getValueInRange(range).replace(/\r\n/g, '\n') !== codeSelection.replace(/\r\n/g, '\n'));
}

export function isFeedbackOnDeletedFile(resource: URI, changes: readonly ISessionFileChange[]): boolean {
	return changes.some(change => isIChatSessionFileChange2(change) && !change.modifiedUri && changeMatchesResource(change, resource));
}

export function getSessionChangeForResource(
	sessionResource: URI | undefined,
	resourceUri: URI,
	agentFeedbackService: IAgentFeedbackService,
): ISessionFileChange | undefined {
	if (!sessionResource) {
		return undefined;
	}

	return agentFeedbackService.getChatChanges(sessionResource).find(change => changeMatchesResource(change, resourceUri));
}

export function createAgentFeedbackContext(
	editor: ICodeEditor,
	codeEditorService: ICodeEditorService,
	resourceUri: URI,
	range: IRange,
): IAgentFeedbackContext {
	const codeSelection = getCodeSelection(editor, codeEditorService, resourceUri, range);
	const diffHunks = getDiffHunks(editor, codeEditorService, resourceUri, range);
	return { codeSelection, diffHunks };
}

function getCodeSelection(
	editor: ICodeEditor,
	codeEditorService: ICodeEditorService,
	resourceUri: URI,
	range: IRange,
): string | undefined {
	const model = getModelForResource(editor, codeEditorService, resourceUri);
	if (!model) {
		return undefined;
	}

	const selection = model.getValueInRange(range);
	return selection.length > 0 ? selection : undefined;
}

function getDiffHunks(
	editor: ICodeEditor,
	codeEditorService: ICodeEditorService,
	resourceUri: URI,
	range: IRange,
): string | undefined {
	const diffEditor = getContainingDiffEditor(editor, codeEditorService);
	if (!diffEditor) {
		return undefined;
	}

	const originalModel = diffEditor.getOriginalEditor().getModel();
	const modifiedModel = diffEditor.getModifiedEditor().getModel();
	if (!originalModel || !modifiedModel) {
		return undefined;
	}

	const selectionIsInOriginal = isEqual(resourceUri, originalModel.uri);
	const selectionIsInModified = isEqual(resourceUri, modifiedModel.uri);
	if (!selectionIsInOriginal && !selectionIsInModified) {
		return undefined;
	}

	const diffResult = diffEditor.getDiffComputationResult();
	if (!diffResult) {
		return undefined;
	}

	const selectionIsEmpty = range.startLineNumber === range.endLineNumber && range.startColumn === range.endColumn;
	const relevantGroups = groupChanges(diffResult.changes2).filter(group => {
		const changeTouchesSelection = (change: DetailedLineRangeMapping) => rangeTouchesChange(range, selectionIsInOriginal ? change.original : change.modified);
		return selectionIsEmpty ? group.some(changeTouchesSelection) : group.every(changeTouchesSelection);
	});
	if (relevantGroups.length === 0) {
		return undefined;
	}

	const originalText = originalModel.getValue();
	const modifiedText = modifiedModel.getValue();
	const originalEndsWithNewline = originalText.length > 0 && originalText.endsWith('\n');
	const modifiedEndsWithNewline = modifiedText.length > 0 && modifiedText.endsWith('\n');
	const originalLines = originalText.split('\n');
	const modifiedLines = modifiedText.split('\n');

	if (originalEndsWithNewline && originalLines[originalLines.length - 1] === '') {
		originalLines.pop();
	}
	if (modifiedEndsWithNewline && modifiedLines[modifiedLines.length - 1] === '') {
		modifiedLines.pop();
	}

	return relevantGroups.map(group => renderHunkGroup(group, originalLines, modifiedLines, originalEndsWithNewline, modifiedEndsWithNewline)).join('\n');
}

function getContainingDiffEditor(editor: ICodeEditor, codeEditorService: ICodeEditorService): IDiffEditor | undefined {
	return codeEditorService.listDiffEditors().find(diffEditor =>
		diffEditor.getModifiedEditor() === editor || diffEditor.getOriginalEditor() === editor
	);
}

function getModelForResource(editor: ICodeEditor, codeEditorService: ICodeEditorService, resourceUri: URI) {
	const currentModel = editor.getModel();
	if (currentModel && isEqual(currentModel.uri, resourceUri)) {
		return currentModel;
	}

	const diffEditor = getContainingDiffEditor(editor, codeEditorService);
	const originalModel = diffEditor?.getOriginalEditor().getModel();
	if (originalModel && isEqual(originalModel.uri, resourceUri)) {
		return originalModel;
	}

	const modifiedModel = diffEditor?.getModifiedEditor().getModel();
	if (modifiedModel && isEqual(modifiedModel.uri, resourceUri)) {
		return modifiedModel;
	}

	return undefined;
}

function groupChanges(changes: readonly DetailedLineRangeMapping[]): DetailedLineRangeMapping[][] {
	const contextSize = 3;
	const groups: DetailedLineRangeMapping[][] = [];
	let currentGroup: DetailedLineRangeMapping[] = [];

	for (const change of changes) {
		if (currentGroup.length === 0) {
			currentGroup.push(change);
			continue;
		}

		const lastChange = currentGroup[currentGroup.length - 1];
		const lastContextEnd = lastChange.original.endLineNumberExclusive - 1 + contextSize;
		const currentContextStart = change.original.startLineNumber - contextSize;
		if (currentContextStart <= lastContextEnd + 1) {
			currentGroup.push(change);
		} else {
			groups.push(currentGroup);
			currentGroup = [change];
		}
	}

	if (currentGroup.length > 0) {
		groups.push(currentGroup);
	}

	return groups;
}

function rangeTouchesChange(
	range: IRange,
	lineRange: { startLineNumber: number; endLineNumberExclusive: number; isEmpty: boolean; contains(lineNumber: number): boolean },
): boolean {
	const isEmptySelection = range.startLineNumber === range.endLineNumber && range.startColumn === range.endColumn;
	if (isEmptySelection) {
		return !lineRange.isEmpty && lineRange.contains(range.startLineNumber);
	}

	const selectionStart = range.startLineNumber;
	const selectionEndExclusive = range.endLineNumber + 1;
	return selectionStart <= lineRange.startLineNumber && lineRange.endLineNumberExclusive <= selectionEndExclusive;
}

function renderHunkGroup(
	group: readonly DetailedLineRangeMapping[],
	originalLines: string[],
	modifiedLines: string[],
	originalEndsWithNewline: boolean,
	modifiedEndsWithNewline: boolean,
): string {
	const contextSize = 3;
	const firstChange = group[0];
	const lastChange = group[group.length - 1];
	const hunkOrigStart = Math.max(1, firstChange.original.startLineNumber - contextSize);
	const hunkOrigEnd = Math.min(originalLines.length, lastChange.original.endLineNumberExclusive - 1 + contextSize);
	const hunkModStart = Math.max(1, firstChange.modified.startLineNumber - contextSize);

	const hunkLines: string[] = [];
	let lastOriginalLineIndex = -1;
	let lastModifiedLineIndex = -1;
	let origLineNum = hunkOrigStart;
	let origCount = 0;
	let modCount = 0;

	for (const change of group) {
		const origStart = change.original.startLineNumber;
		const origEnd = change.original.endLineNumberExclusive;
		const modStart = change.modified.startLineNumber;
		const modEnd = change.modified.endLineNumberExclusive;

		while (origLineNum < origStart) {
			const idx = hunkLines.length;
			hunkLines.push(` ${originalLines[origLineNum - 1]}`);
			if (origLineNum === originalLines.length) {
				lastOriginalLineIndex = idx;
			}
			const modLineNum = hunkModStart + modCount;
			if (modLineNum === modifiedLines.length) {
				lastModifiedLineIndex = idx;
			}
			origLineNum++;
			origCount++;
			modCount++;
		}

		for (let i = origStart; i < origEnd; i++) {
			const idx = hunkLines.length;
			hunkLines.push(`-${originalLines[i - 1]}`);
			if (i === originalLines.length) {
				lastOriginalLineIndex = idx;
			}
			origLineNum++;
			origCount++;
		}

		for (let i = modStart; i < modEnd; i++) {
			const idx = hunkLines.length;
			hunkLines.push(`+${modifiedLines[i - 1]}`);
			if (i === modifiedLines.length) {
				lastModifiedLineIndex = idx;
			}
			modCount++;
		}
	}

	while (origLineNum <= hunkOrigEnd) {
		const idx = hunkLines.length;
		hunkLines.push(` ${originalLines[origLineNum - 1]}`);
		if (origLineNum === originalLines.length) {
			lastOriginalLineIndex = idx;
		}
		const modLineNum = hunkModStart + modCount;
		if (modLineNum === modifiedLines.length) {
			lastModifiedLineIndex = idx;
		}
		origLineNum++;
		origCount++;
		modCount++;
	}

	const header = `@@ -${hunkOrigStart},${origCount} +${hunkModStart},${modCount} @@`;
	const result = [header, ...hunkLines];

	if (!originalEndsWithNewline && lastOriginalLineIndex >= 0) {
		result.splice(lastOriginalLineIndex + 2, 0, '\\ No newline at end of file');
	} else if (!modifiedEndsWithNewline && lastModifiedLineIndex >= 0) {
		result.splice(lastModifiedLineIndex + 2, 0, '\\ No newline at end of file');
	}

	return result.join('\n');
}

function getMultiDiffResources(input: SessionChangesEditorInput | MultiDiffEditorInput, reader?: IReader) {
	return input.resources.read(reader) ?? (input instanceof MultiDiffEditorInput ? input.initialResources : undefined) ?? [];
}

export function getActiveResourceCandidates(input: Parameters<typeof EditorResourceAccessor.getOriginalUri>[0]): URI[] {
	const result: URI[] = [];

	if (input instanceof SessionChangesEditorInput || input instanceof MultiDiffEditorInput) {
		for (const item of getMultiDiffResources(input)) {
			if (item.originalUri) { result.push(item.originalUri); }
			if (item.modifiedUri) { result.push(item.modifiedUri); }
		}
		return result;
	}

	const resources = EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.BOTH });
	if (!resources) {
		return result;
	}

	if (URI.isUri(resources)) {
		result.push(resources);
		return result;
	}

	if (resources.secondary) {
		result.push(resources.secondary);
	}
	if (resources.primary) {
		result.push(resources.primary);
	}

	return result;
}

/** A resource candidate paired with the feedback session it is scoped to. */
export interface IFeedbackSessionCandidate {
	/** The first candidate resource that resolved to {@link sessionResource}. */
	readonly resource: URI;
	readonly sessionResource: URI;
}

/**
 * Maps resource candidates to their feedback session, yielding every distinct
 * session at most once. A Changes multi-diff contributes an original and a
 * modified URI per file and can hold thousands of files, so session-scoped work
 * (resolving the backend, reading feedback, building comments) must run once per
 * session rather than once per file. Iteration stays lazy so callers keep their
 * early exit once a session with comments is found.
 */
export function* getFeedbackSessionCandidates(candidates: Iterable<URI>, resolveSessionResource: (resource: URI) => URI | undefined): Iterable<IFeedbackSessionCandidate> {
	const seenSessions = new ResourceSet();
	for (const resource of candidates) {
		const sessionResource = resolveSessionResource(resource);
		if (!sessionResource || seenSessions.has(sessionResource)) {
			continue;
		}
		seenSessions.add(sessionResource);
		yield { resource, sessionResource };
	}
}

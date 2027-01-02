/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IDiffEditor, isDiffEditor } from '../../../../editor/browser/editorBrowser.js';
import { ITextResourceConfigurationService } from '../../../../editor/common/services/textResourceConfiguration.js';
import { DiffEditorViewMode } from '../../../../editor/common/config/editorOptions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ActiveCustomEditorDiffCanToggleLayoutContext } from '../../../common/contextkeys.js';
import { DiffEditorInput } from '../../../common/editor/diffEditorInput.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { EditorResourceAccessor, IEditorPane, isDiffEditorInput, isEditorCommandsContext, IUntypedEditorInput, SideBySideEditor } from '../../../common/editor.js';
import { TextDiffEditor } from './textDiffEditor.js';

interface IDiffEditorWidthBasedLayoutReset {
	resetDiffEditorWidthBasedLayout(): void;
}

function hasDiffEditorWidthBasedLayoutReset(pane: IEditorPane): pane is IEditorPane & IDiffEditorWidthBasedLayoutReset {
	return 'resetDiffEditorWidthBasedLayout' in pane && typeof pane.resetDiffEditorWidthBasedLayout === 'function';
}

/**
 * An editor pane that lays out its diffs by a view mode of its own rather than by the diff editor settings, such as the
 * Changes editor of sessions. The view mode commands set its view mode while it is the active editor.
 */
export interface IDiffEditorViewModeOwner {
	setDiffEditorViewMode(mode: DiffEditorViewMode): void;
	toggleDiffEditorRenderSideBySide(): void;
}

function isDiffEditorViewModeOwner(pane: IEditorPane | undefined): pane is IEditorPane & IDiffEditorViewModeOwner {
	return !!pane && typeof (pane as Partial<IDiffEditorViewModeOwner>).setDiffEditorViewMode === 'function' && typeof (pane as Partial<IDiffEditorViewModeOwner>).toggleDiffEditorRenderSideBySide === 'function';
}

/** An editor input that can navigate to a diff change. */
export interface IDiffEditorChangeNavigator {
	navigateToChange(next: boolean): Promise<void>;
}

/** Checks whether an input can navigate to a diff change. */
export function isDiffEditorChangeNavigator(input: unknown): input is IDiffEditorChangeNavigator {
	return !!input && typeof (input as Partial<IDiffEditorChangeNavigator>).navigateToChange === 'function';
}

export const IDiffEditorCommandsService = createDecorator<IDiffEditorCommandsService>('diffEditorCommandsService');

/** Which side of the active diff editor to focus. */
export const enum FocusTextDiffEditorMode {
	Original,
	Modified,
	Toggle
}

/**
 * Backs the diff-editor commands (see {@link registerDiffEditorCommands}). The Agents window
 * overrides this to also drive its multi-diff Changes editor.
 */
export interface IDiffEditorCommandsService {
	readonly _serviceBrand: undefined;

	/** Toggles inline vs. side-by-side rendering for the active diff editor. */
	toggleRenderSideBySide(args: unknown[]): Promise<void>;

	/** Sets the layout mode for the active diff editor. */
	setViewMode(args: unknown[], mode: DiffEditorViewMode): Promise<void>;

	/** Opens the original or modified side of the active diff editor, whichever has focus, as its own editor. */
	openActiveDiffSide(): Promise<void>;

	/** Navigates to the next or previous change in the active diff editor. */
	navigateInDiffEditor(args: unknown[], next: boolean): void;

	/** Focuses the original, modified, or currently unfocused side of the active diff editor. */
	focusInDiffEditor(args: unknown[], mode: FocusTextDiffEditorMode): void;

	/** Toggles whether the active diff editor ignores trim whitespace. */
	toggleDiffIgnoreTrimWhitespace(args: unknown[]): Promise<void>;

	/** Swaps the original and modified sides of the active diff editor. */
	swapDiffSides(args: unknown[]): Promise<void>;
}

export class DiffEditorCommandsService implements IDiffEditorCommandsService {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IEditorService protected readonly editorService: IEditorService,
		@ITextResourceConfigurationService private readonly textResourceConfigurationService: ITextResourceConfigurationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
	) { }

	async toggleRenderSideBySide(args: unknown[]): Promise<void> {
		const viewModeOwner = this.getActiveDiffEditorViewModeOwner(args);
		if (viewModeOwner) {
			viewModeOwner.toggleDiffEditorRenderSideBySide();
			return;
		}

		const modifiedResource = this.getActiveDiffModifiedResource(args);
		if (!modifiedResource) {
			return;
		}

		const key = 'diffEditor.renderSideBySide';
		const value = this.textResourceConfigurationService.getValue(modifiedResource, key);
		await this.textResourceConfigurationService.updateValue(modifiedResource, key, !value);
	}

	async setViewMode(args: unknown[], mode: DiffEditorViewMode): Promise<void> {
		const viewModeOwner = this.getActiveDiffEditorViewModeOwner(args);
		if (viewModeOwner) {
			viewModeOwner.setDiffEditorViewMode(mode);
			return;
		}

		const activeDiffEditor = this.getActiveDiffEditor(args);
		const control = activeDiffEditor?.control;
		const modifiedResource = control?.getModifiedEditor().getModel()?.uri;
		if (!modifiedResource) {
			return;
		}

		switch (mode) {
			case 'inline':
				await this.textResourceConfigurationService.updateValue(modifiedResource, 'diffEditor.renderSideBySide', false);
				break;
			case 'sideBySide':
				await Promise.all([
					this.textResourceConfigurationService.updateValue(modifiedResource, 'diffEditor.renderSideBySide', true),
					this.textResourceConfigurationService.updateValue(modifiedResource, 'diffEditor.useInlineViewWhenSpaceIsLimited', false),
				]);
				break;
			case 'automatic':
				await Promise.all([
					this.textResourceConfigurationService.updateValue(modifiedResource, 'diffEditor.renderSideBySide', true),
					this.textResourceConfigurationService.updateValue(modifiedResource, 'diffEditor.useInlineViewWhenSpaceIsLimited', true),
				]);
				if (activeDiffEditor && hasDiffEditorWidthBasedLayoutReset(activeDiffEditor.pane)) {
					activeDiffEditor.pane.resetDiffEditorWidthBasedLayout();
				} else {
					control.resetWidthBasedLayout();
				}
				break;
		}
	}

	async openActiveDiffSide(): Promise<void> {
		const activeEditor = this.editorService.activeEditor;
		const activeTextEditorControl = this.editorService.activeTextEditorControl;
		if (!isDiffEditor(activeTextEditorControl) || !(activeEditor instanceof DiffEditorInput)) {
			return;
		}

		let editor: EditorInput | undefined;
		const originalEditor = activeTextEditorControl.getOriginalEditor();
		if (originalEditor.hasTextFocus()) {
			editor = activeEditor.original;
		} else {
			editor = activeEditor.modified;
		}

		await this.editorService.openEditor(editor);
	}

	navigateInDiffEditor(args: unknown[], next: boolean): void {
		const resource = args[0] instanceof URI ? args[0] : undefined;
		if (resource) {
			const navigateInPane = (pane: IEditorPane | undefined): boolean => {
				if (pane instanceof TextDiffEditor && pane.input instanceof DiffEditorInput && isEqual(pane.input.primary.resource, resource)) {
					pane.getControl()?.goToDiff(next ? 'next' : 'previous');
					return true;
				}

				const input = pane?.input;
				if (input instanceof DiffEditorInput) {
					const modified = input.modified;
					if (isDiffEditorChangeNavigator(modified) && modified.resource && isEqual(modified.resource, resource)) {
						void modified.navigateToChange(next);
						return true;
					}
				}

				return false;
			};

			const context = args.find(isEditorCommandsContext);
			if (context) {
				const contextPane = this.editorService.visibleEditorPanes.find(candidate => candidate.group.id === context.groupId);
				if (navigateInPane(contextPane)) {
					return;
				}
			}

			const panes: (IEditorPane | undefined)[] = [this.editorService.activeEditorPane, ...this.editorService.visibleEditorPanes];

			for (const pane of panes) {
				if (pane instanceof TextDiffEditor && pane.input instanceof DiffEditorInput && isEqual(pane.input.primary.resource, resource)) {
					pane.getControl()?.goToDiff(next ? 'next' : 'previous');
					return;
				}
			}

			for (const pane of panes) {
				const input = pane?.input;
				if (!(input instanceof DiffEditorInput)) {
					continue;
				}

				const modified = input.modified;
				if (isDiffEditorChangeNavigator(modified) && modified.resource && isEqual(modified.resource, resource)) {
					void modified.navigateToChange(next);
					return;
				}
			}

			return;
		}

		const context = args.find(isEditorCommandsContext);
		const targetPane: IEditorPane | undefined = context
			? this.editorService.visibleEditorPanes.find(candidate => candidate.group.id === context.groupId)
			: this.editorService.activeEditorPane;

		if (targetPane instanceof TextDiffEditor) {
			targetPane.getControl()?.goToDiff(next ? 'next' : 'previous');
			return;
		}

		const targetEditor = context ? targetPane?.input : this.editorService.activeEditor;
		if (targetEditor instanceof DiffEditorInput && isDiffEditorChangeNavigator(targetEditor.modified)) {
			void targetEditor.modified.navigateToChange(next);
			return;
		}

		this.getActiveTextDiffEditor(args)?.getControl()?.goToDiff(next ? 'next' : 'previous');
	}

	focusInDiffEditor(args: unknown[], mode: FocusTextDiffEditorMode): void {
		const activeTextDiffEditor = this.getActiveTextDiffEditor(args);

		if (activeTextDiffEditor) {
			switch (mode) {
				case FocusTextDiffEditorMode.Original:
					activeTextDiffEditor.getControl()?.getOriginalEditor().focus();
					break;
				case FocusTextDiffEditorMode.Modified:
					activeTextDiffEditor.getControl()?.getModifiedEditor().focus();
					break;
				case FocusTextDiffEditorMode.Toggle:
					if (activeTextDiffEditor.getControl()?.getModifiedEditor().hasWidgetFocus()) {
						return this.focusInDiffEditor(args, FocusTextDiffEditorMode.Original);
					} else {
						return this.focusInDiffEditor(args, FocusTextDiffEditorMode.Modified);
					}
			}
		}
	}

	async toggleDiffIgnoreTrimWhitespace(args: unknown[]): Promise<void> {
		const activeTextDiffEditor = this.getActiveTextDiffEditor(args);

		const model = activeTextDiffEditor?.getControl()?.getModifiedEditor()?.getModel();
		if (!model) {
			return;
		}

		const key = 'diffEditor.ignoreTrimWhitespace';
		const value = this.textResourceConfigurationService.getValue(model.uri, key);
		await this.textResourceConfigurationService.updateValue(model.uri, key, !value);
	}

	async swapDiffSides(args: unknown[]): Promise<void> {
		const diffEditor = this.getActiveTextDiffEditor(args);
		const activeGroup = diffEditor?.group;
		const diffInput = diffEditor?.input;
		if (!diffEditor || typeof activeGroup === 'undefined' || !(diffInput instanceof DiffEditorInput) || !diffInput.modified.resource) {
			return;
		}

		const untypedDiffInput = diffInput.toUntyped({ preserveViewState: activeGroup.id, preserveResource: true });
		if (!untypedDiffInput) {
			return;
		}

		// Since we are about to replace the diff editor, make
		// sure to first open the modified side if it is not
		// yet opened. This ensures that the swapping is not
		// bringing up a confirmation dialog to save.
		if (diffInput.modified.isModified() && this.editorService.findEditors({ resource: diffInput.modified.resource, typeId: diffInput.modified.typeId, editorId: diffInput.modified.editorId }).length === 0) {
			const editorToOpen: IUntypedEditorInput = { ...untypedDiffInput.modified };
			if (!editorToOpen.options) {
				editorToOpen.options = {};
			}
			editorToOpen.options.pinned = true;
			editorToOpen.options.inactive = true;

			await this.editorService.openEditor(editorToOpen, activeGroup);
		}

		// Replace the input with the swapped variant
		await this.editorService.replaceEditors([
			{
				editor: diffInput,
				replacement: {
					...untypedDiffInput,
					original: untypedDiffInput.modified,
					modified: untypedDiffInput.original,
					options: {
						...untypedDiffInput.options,
						pinned: true
					}
				}
			}
		], activeGroup);
	}

	/**
	 * The editor that lays out its diffs by its own view mode that the command targets: that of the editor group it is invoked
	 * from, else the active editor. None when the command targets the diff of a resource.
	 */
	private getActiveDiffEditorViewModeOwner(args: unknown[]): IDiffEditorViewModeOwner | undefined {
		if (args[0] instanceof URI) {
			return undefined;
		}
		const context = args.find(isEditorCommandsContext);
		const pane = context
			? this.editorService.visibleEditorPanes.find(candidate => candidate.group.id === context.groupId)
			: this.editorService.activeEditorPane;
		return isDiffEditorViewModeOwner(pane) ? pane : undefined;
	}

	private getActiveTextDiffEditor(args: unknown[]): TextDiffEditor | undefined {
		const resource = args.length > 0 && args[0] instanceof URI ? args[0] : undefined;

		for (const editor of [this.editorService.activeEditorPane, ...this.editorService.visibleEditorPanes]) {
			if (editor instanceof TextDiffEditor && (!resource || editor.input instanceof DiffEditorInput && isEqual(editor.input.primary.resource, resource))) {
				return editor;
			}
		}

		return undefined;
	}

	private getActiveDiffEditor(args: unknown[]): { pane: IEditorPane; control: IDiffEditor } | undefined {
		const textDiffEditor = this.getActiveTextDiffEditor(args);
		const textDiffControl = textDiffEditor?.getControl();
		if (textDiffEditor && textDiffControl) {
			return { pane: textDiffEditor, control: textDiffControl };
		}

		const resource = args.length > 0 && args[0] instanceof URI ? args[0] : undefined;
		for (const pane of [this.editorService.activeEditorPane, ...this.editorService.visibleEditorPanes]) {
			const control = pane?.getControl();
			if (!pane || !isDiffEditor(control)) {
				continue;
			}

			const modifiedResource = control.getModifiedEditor().getModel()?.uri;
			const inputResource = pane.input
				? EditorResourceAccessor.getCanonicalUri(pane.input, { supportSideBySide: SideBySideEditor.PRIMARY })
				: undefined;
			if (!resource || (modifiedResource && isEqual(modifiedResource, resource)) || (inputResource && isEqual(inputResource, resource))) {
				return { pane, control };
			}
		}

		return undefined;
	}

	private getActiveDiffModifiedResource(args: unknown[]): URI | undefined {
		const model = this.getActiveDiffEditor(args)?.control.getModifiedEditor().getModel();
		if (model) {
			return model.uri;
		}

		const resource = args.length > 0 && args[0] instanceof URI ? args[0] : undefined;
		if (ActiveCustomEditorDiffCanToggleLayoutContext.getValue(this.contextKeyService)) {
			const activeCustomDiffModifiedResource = EditorResourceAccessor.getOriginalUri(this.editorService.activeEditor, { supportSideBySide: SideBySideEditor.PRIMARY });
			if (activeCustomDiffModifiedResource && (!resource || isEqual(activeCustomDiffModifiedResource, resource))) {
				return activeCustomDiffModifiedResource;
			}
		}

		for (const editor of [this.editorService.activeEditor, ...this.editorService.visibleEditors]) {
			if (isDiffEditorInput(editor) && editor.modified.resource && (!resource || isEqual(editor.modified.resource, resource))) {
				return editor.modified.resource;
			}
		}

		return undefined;
	}
}

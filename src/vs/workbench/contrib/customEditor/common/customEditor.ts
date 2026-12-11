/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { distinct } from '../../../../base/common/arrays.js';
import { Event } from '../../../../base/common/event.js';
import { IMarkdownString } from '../../../../base/common/htmlContent.js';
import { IDisposable, IReference } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { SymbolKind } from '../../../../editor/common/languages.js';
import * as nls from '../../../../nls.js';
import { FileFilter } from '../../../../platform/dialogs/common/dialogs.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IRevertOptions, ISaveOptions } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { globMatchesResource, priorityToRank, RegisteredEditorPriority, RegisteredEditorPriorityInfo } from '../../../services/editor/common/editorResolverService.js';

export const ICustomEditorService = createDecorator<ICustomEditorService>('customEditorService');

export const CONTEXT_ACTIVE_CUSTOM_EDITOR_ID = new RawContextKey<string>('activeCustomEditorId', '', {
	type: 'string',
	description: nls.localize('context.customEditor', "The viewType of the currently active custom editor."),
});

export const CONTEXT_FOCUSED_CUSTOM_EDITOR_IS_EDITABLE = new RawContextKey<boolean>('focusedCustomEditorIsEditable', false);

/**
 * A built-in editor input that replaced a custom editor contributed by an extension. Extensions
 * keep seeing it as that custom editor, for example in the tab API and the `activeCustomEditorId`
 * context key.
 */
export interface ICustomEditorCompatibleInput {
	/**
	 * View type of the custom editor that the input replaced.
	 */
	readonly customEditorViewType: string;
	readonly resource: URI;
}

export function isCustomEditorCompatibleInput(input: EditorInput | undefined): input is EditorInput & ICustomEditorCompatibleInput {
	const candidate = input as (EditorInput & Partial<ICustomEditorCompatibleInput>) | undefined;
	return typeof candidate?.customEditorViewType === 'string' && URI.isUri(candidate.resource);
}

export interface CustomEditorCapabilities {
	readonly saveAsFilters?: FileFilter[];
	readonly supportsMultipleEditorsPerDocument?: boolean;
	readonly isTextEditor?: boolean;
	readonly supportsInlineDiff?: boolean;
	readonly supportsSideBySideDiff?: boolean;
}

export interface ICustomEditorService {
	_serviceBrand: any;

	readonly models: ICustomEditorModelManager;

	registerCustomEditorCapabilities(viewType: string, options: CustomEditorCapabilities): IDisposable;
	getCustomEditorCapabilities(viewType: string): CustomEditorCapabilities | undefined;
}

export interface ICustomEditorModelManager {
	getAllModels(resource: URI): Promise<ICustomEditorModel[]>;

	get(resource: URI, viewType: string): Promise<ICustomEditorModel | undefined>;

	tryRetain(resource: URI, viewType: string): Promise<IReference<ICustomEditorModel>> | undefined;

	add(resource: URI, viewType: string, model: Promise<ICustomEditorModel>): Promise<IReference<ICustomEditorModel>>;

	disposeAllModelsForView(viewType: string): void;

	disposeAllModelsForResource(resource: URI): void;
}

export interface ICustomEditorModel extends IDisposable {
	readonly viewType: string;
	readonly resource: URI;
	readonly backupId: string | undefined;
	readonly canHotExit: boolean;

	isReadonly(): boolean | IMarkdownString;
	readonly onDidChangeReadonly: Event<void>;

	isOrphaned(): boolean;
	readonly onDidChangeOrphaned: Event<void>;

	isDirty(): boolean;
	readonly onDidChangeDirty: Event<void>;

	revert(options?: IRevertOptions): Promise<void>;

	saveCustomEditor(options?: ISaveOptions): Promise<URI | undefined>;
	saveCustomEditorAs(resource: URI, targetResource: URI, currentOptions?: ISaveOptions): Promise<boolean>;
}

/** A symbol in the outline that an extension provides for a custom editor. */
export interface ICustomEditorOutlineSymbol {
	/** The position of the symbol in document order, in its version of the outline. */
	readonly id: number;
	readonly name: string;
	readonly detail?: string;
	readonly kind: SymbolKind;
	readonly children?: readonly ICustomEditorOutlineSymbol[];
}

export const enum CustomEditorPriority {
	default = 'default',
	builtin = 'builtin',
	option = 'option',
	explicit = 'explicit',
}

export const enum CustomEditorDiffEditorLayout {
	Inline = 'inline',
	SideBySide = 'sideBySide',
}

export interface CustomEditorSelector {
	readonly filenamePattern?: string;
}

export type CustomEditorPriorityInfo = Omit<RegisteredEditorPriorityInfo, 'merge'>;

export interface CustomEditorDescriptor {
	readonly id: string;
	readonly displayName: string;
	readonly providerDisplayName: string;
	readonly priority: CustomEditorPriorityInfo;
	readonly selector: readonly CustomEditorSelector[];
	/** Serialized context key expression under which the editor is available. */
	readonly when?: string;
	/** Maximum size in bytes of resources the editor is used for automatically. */
	readonly maxFileSize?: number;
	/**
	 * Markdown of the accessibility help of the custom editor.
	 */
	readonly accessibilityHelpContent?: string;
}

export class CustomEditorInfo implements CustomEditorDescriptor {

	public readonly id: string;
	public readonly displayName: string;
	public readonly providerDisplayName: string;
	public readonly priority: CustomEditorPriorityInfo;
	public readonly selector: readonly CustomEditorSelector[];
	public readonly when: string | undefined;
	public readonly maxFileSize: number | undefined;
	public readonly accessibilityHelpContent: string | undefined;

	constructor(descriptor: CustomEditorDescriptor) {
		this.id = descriptor.id;
		this.displayName = descriptor.displayName;
		this.providerDisplayName = descriptor.providerDisplayName;
		this.priority = descriptor.priority;
		this.selector = descriptor.selector;
		this.when = descriptor.when;
		this.maxFileSize = descriptor.maxFileSize;
		this.accessibilityHelpContent = descriptor.accessibilityHelpContent;
	}

	matches(resource: URI): boolean {
		return this.selector.some(selector => selector.filenamePattern && globMatchesResource(selector.filenamePattern, resource));
	}
}

export class CustomEditorInfoCollection {

	public readonly allEditors: readonly CustomEditorInfo[];

	constructor(
		editors: readonly CustomEditorInfo[],
	) {
		this.allEditors = distinct(editors, editor => editor.id);
	}

	public get length(): number { return this.allEditors.length; }

	/**
	 * Find the single default editor to use (if any) by looking at the editor's priority and the
	 * other contributed editors.
	 */
	public get defaultEditor(): CustomEditorInfo | undefined {
		return this.allEditors.find(editor => {
			switch (editor.priority.editor) {
				case RegisteredEditorPriority.default:
				case RegisteredEditorPriority.builtin:
					// A default editor must have higher priority than all other contributed editors.
					return this.allEditors.every(otherEditor =>
						otherEditor === editor || isLowerPriority(otherEditor, editor));

				default:
					return false;
			}
		});
	}

	/**
	 * Find the best available editor to use.
	 *
	 * Unlike the `defaultEditor`, a bestAvailableEditor can exist even if there are other editors with
	 * the same priority.
	 */
	public get bestAvailableEditor(): CustomEditorInfo | undefined {
		const editors = Array.from(this.allEditors).sort((a, b) => {
			return priorityToRank(a.priority.editor) - priorityToRank(b.priority.editor);
		});
		return editors[0];
	}
}

function isLowerPriority(otherEditor: CustomEditorInfo, editor: CustomEditorInfo): unknown {
	return priorityToRank(otherEditor.priority.editor) < priorityToRank(editor.priority.editor);
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { distinct, insert } from '../../../../base/common/arrays.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, PauseableEmitter } from '../../../../base/common/event.js';
import * as glob from '../../../../base/common/glob.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { extname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { EditorActivation, EditorResolution } from '../../../../platform/editor/common/editor.js';
import { ByteSize, FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, NotificationPriority, Severity } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { DEFAULT_EDITOR_ASSOCIATION, EditorInputWithOptions, EditorResourceAccessor, IResourceSideBySideEditorInput, isEditorInputWithOptions, isEditorInputWithOptionsAndGroup, isResourceDiffEditorInput, isResourceMergeEditorInput, isResourceMultiDiffEditorInput, isResourceSideBySideEditorInput, isUntitledResourceEditorInput, IUntypedEditorInput, SideBySideEditor } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { SideBySideEditorInput } from '../../../common/editor/sideBySideEditorInput.js';
import { IExtensionService } from '../../extensions/common/extensions.js';
import { IUntitledTextEditorService } from '../../untitled/common/untitledTextEditorService.js';
import { findGroup } from '../common/editorGroupFinder.js';
import { IEditorGroup, IEditorGroupsService } from '../common/editorGroupsService.js';
import { diffEditorsAssociationsSettingId, EditorAssociation, EditorAssociations, EditorInputFactoryObject, EditorMatchRule, EditorMatchRuleSource, editorsAssociationsSettingId, globMatchesResource, EditorMatches, IEditorResolverService, IEditorResolverServiceGetAllEditorsOptions, IEditorResolverServiceGetEditorMatchesOptions, IEditorResolverServiceGetEditorsOptions, isUnconfiguredUniversalOptionalEditorMatch, ISetDefaultEditorOptions, IWillSetDefaultEditorEvent, priorityToRank, RegisteredEditorInfo, RegisteredEditorOptions, RegisteredEditorPriority, RegisteredEditorRegistrationInfo, ResolvedEditor, ResolvedStatus, toRegisteredEditorPriorityInfo } from '../common/editorResolverService.js';
import { PreferredGroup } from '../common/editorService.js';
import { CONFIGURE_DEFAULT_EDITOR_COMMAND_ID } from './openWithEditorPicker.js';

const SCHEME_PREFIX_REGEX = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

function isGlobPatternApplicableToUntitled(globPattern: string | glob.IRelativePattern): boolean {
	const pattern = (typeof globPattern === 'string' ? globPattern : globPattern.pattern).trim();
	if (pattern.length === 0) {
		return false;
	}
	if (typeof globPattern === 'string') {
		const schemeMatch = SCHEME_PREFIX_REGEX.exec(pattern);
		if (schemeMatch) {
			return schemeMatch[1].toLowerCase() === Schemas.untitled;
		}
	}
	return true;
}

interface RegisteredEditor {
	globPattern: string | glob.IRelativePattern;
	editorInfo: RegisteredEditorInfo;
	options?: RegisteredEditorOptions;
	editorFactoryObject: EditorInputFactoryObject;
}

type RegisteredEditors = Array<RegisteredEditor>;

const enum EditorSelectionSource {
	Requested,
	UserAssociation,
	EditorPriority,
	None
}

type EditorSelection =
	| { readonly editor: RegisteredEditor; readonly source: EditorSelectionSource.Requested; readonly conflictingDefault: false }
	| { readonly editor: RegisteredEditor; readonly source: EditorSelectionSource.UserAssociation; readonly association: EditorAssociation; readonly conflictingDefault: false }
	| { readonly editor: RegisteredEditor; readonly source: EditorSelectionSource.EditorPriority; readonly conflictingDefault: boolean }
	| { readonly editor: undefined; readonly source: EditorSelectionSource.None; readonly conflictingDefault: false };

type DefaultEditorSelection = Exclude<EditorSelection, { readonly source: EditorSelectionSource.Requested }>;

function normalizeRegisteredEditorInfo(editorInfo: RegisteredEditorRegistrationInfo): RegisteredEditorInfo {
	return {
		id: editorInfo.id,
		label: editorInfo.label,
		detail: editorInfo.detail,
		priority: toRegisteredEditorPriorityInfo(editorInfo.priority),
		when: editorInfo.when,
		maxFileSize: editorInfo.maxFileSize,
	};
}

const enum EditorAssociationType {
	Editor,
	DiffEditor,
	MergeEditor
}

export class EditorResolverService extends Disposable implements IEditorResolverService {
	readonly _serviceBrand: undefined;

	// Events
	private readonly _onDidChangeEditorRegistrations = this._register(new PauseableEmitter<void>());
	readonly onDidChangeEditorRegistrations = this._onDidChangeEditorRegistrations.event;

	private readonly _onWillSetDefaultEditor = this._register(new Emitter<IWillSetDefaultEditorEvent>());
	readonly onWillSetDefaultEditor = this._onWillSetDefaultEditor.event;

	// Constants
	private static readonly cacheStorageID = 'editorOverrideService.cache';
	private static readonly conflictingDefaultsStorageID = 'editorOverrideService.conflictingDefaults';

	// Data Stores
	private _editors: Map<string | glob.IRelativePattern, Map<string, RegisteredEditors>> = new Map<string | glob.IRelativePattern, Map<string, RegisteredEditors>>();
	private _flattenedEditors: Map<string | glob.IRelativePattern, RegisteredEditors> = new Map();
	private _shouldReFlattenEditors = true;
	private cache: Set<string> | undefined;

	constructor(
		@IEditorGroupsService private readonly editorGroupService: IEditorGroupsService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@INotificationService private readonly notificationService: INotificationService,
		@IStorageService private readonly storageService: IStorageService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@ILogService private readonly logService: ILogService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IModelService private readonly modelService: IModelService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IUntitledTextEditorService private readonly untitledTextEditorService: IUntitledTextEditorService,
		@IFileService private readonly fileService: IFileService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
	) {
		super();
		// Read in the cache on statup
		this.cache = new Set<string>(JSON.parse(this.storageService.get(EditorResolverService.cacheStorageID, StorageScope.PROFILE, JSON.stringify([]))));
		this.storageService.remove(EditorResolverService.cacheStorageID, StorageScope.PROFILE);

		this._register(this.storageService.onWillSaveState(() => {
			// We want to store the glob patterns we would activate on, this allows us to know if we need to await the ext host on startup for opening a resource
			this.cacheEditors();
		}));

		// When extensions have registered we no longer need the cache
		this._register(this.extensionService.onDidRegisterExtensions(() => {
			this.cache = undefined;
		}));
	}

	private resolveUntypedInputAndGroup(editor: IUntypedEditorInput, preferredGroup: PreferredGroup | undefined): Promise<[IUntypedEditorInput, IEditorGroup, EditorActivation | undefined] | undefined> | [IUntypedEditorInput, IEditorGroup, EditorActivation | undefined] | undefined {
		const untypedEditor = editor;

		// Use the untyped editor to find a group
		const findGroupResult = this.instantiationService.invokeFunction(findGroup, untypedEditor, preferredGroup);
		if (findGroupResult instanceof Promise) {
			return findGroupResult.then(([group, activation]) => [untypedEditor, group, activation]);
		} else {
			const [group, activation] = findGroupResult;
			return [untypedEditor, group, activation];
		}
	}

	async resolveEditor(editor: IUntypedEditorInput, preferredGroup: PreferredGroup | undefined): Promise<ResolvedEditor> {
		// Update the flattened editors
		this._flattenedEditors = this._flattenEditorsMap();

		// Special case: side by side editors requires us to
		// independently resolve both sides and then build
		// a side by side editor with the result
		if (isResourceSideBySideEditorInput(editor)) {
			return this.doResolveSideBySideEditor(editor, preferredGroup);
		}

		let resolvedUntypedAndGroup: [IUntypedEditorInput, IEditorGroup, EditorActivation | undefined] | undefined;
		const resolvedUntypedAndGroupResult = this.resolveUntypedInputAndGroup(editor, preferredGroup);
		if (resolvedUntypedAndGroupResult instanceof Promise) {
			resolvedUntypedAndGroup = await resolvedUntypedAndGroupResult;
		} else {
			resolvedUntypedAndGroup = resolvedUntypedAndGroupResult;
		}

		if (!resolvedUntypedAndGroup) {
			return ResolvedStatus.NONE;
		}
		// Get the resolved untyped editor, group, and activation
		const [untypedEditor, group, activation] = resolvedUntypedAndGroup;
		if (activation) {
			untypedEditor.options = { ...untypedEditor.options, activation };
		}

		let resource = EditorResourceAccessor.getCanonicalUri(untypedEditor, { supportSideBySide: SideBySideEditor.PRIMARY });

		// If it was resolved before we await for the extensions to activate and then proceed with resolution or else the backing extensions won't be registered
		const editorAssociationType = isResourceDiffEditorInput(untypedEditor) ? EditorAssociationType.DiffEditor : isResourceMergeEditorInput(untypedEditor) ? EditorAssociationType.MergeEditor : EditorAssociationType.Editor;
		if (this.cache && resource && (this.resourceMatchesCache(resource) || this.resourceMatchesUserAssociation(resource, editorAssociationType))) {
			await this.extensionService.whenInstalledExtensionsRegistered();
			// Editors contributed by extensions may have been registered while waiting
			this._flattenedEditors = this._flattenEditorsMap();
		}

		// Undefined resource -> untilted. Other malformed URI's are unresolvable
		if (resource === undefined) {
			resource = URI.from({ scheme: Schemas.untitled });
		} else if (resource.scheme === undefined || resource === null) {
			return ResolvedStatus.NONE;
		}

		// Resolved the editor ID as much as possible, now find a given editor
		let { editor: selectedEditor, conflictingDefault } = this.getEditor(resource, untypedEditor.options?.override, editorAssociationType);
		// If no editor was found and this was a typed editor or an editor with an explicit override we could not resolve it
		if (!selectedEditor && (untypedEditor.options?.override || isEditorInputWithOptions(editor))) {
			return ResolvedStatus.NONE;
		} else if (!selectedEditor) {
			// Simple untyped editors that we could not resolve will be resolved to the default editor
			const resolvedEditor = this.getEditor(resource, DEFAULT_EDITOR_ASSOCIATION.id, editorAssociationType);
			selectedEditor = resolvedEditor?.editor;
			conflictingDefault = resolvedEditor?.conflictingDefault;
			if (!selectedEditor) {
				return ResolvedStatus.NONE;
			}
		}

		// In the special case of diff editors we do some more work to determine the correct editor for both sides
		if (isResourceDiffEditorInput(untypedEditor) && untypedEditor.options?.override === undefined) {
			let resource2 = EditorResourceAccessor.getCanonicalUri(untypedEditor, { supportSideBySide: SideBySideEditor.SECONDARY });
			if (!resource2) {
				resource2 = URI.from({ scheme: Schemas.untitled });
			}
			const { editor: selectedEditor2 } = this.getEditor(resource2, undefined, editorAssociationType);
			if (!selectedEditor2 || selectedEditor.editorInfo.id !== selectedEditor2.editorInfo.id) {
				const { editor: selectedDiff, conflictingDefault: conflictingDefaultDiff } = this.getEditor(resource, DEFAULT_EDITOR_ASSOCIATION.id, editorAssociationType);
				selectedEditor = selectedDiff;
				conflictingDefault = conflictingDefaultDiff;
			}
			if (!selectedEditor) {
				return ResolvedStatus.NONE;
			}
		}

		const maxFileSize = selectedEditor.editorInfo.maxFileSize;
		if (maxFileSize !== undefined && untypedEditor.options?.override === undefined) {
			const resources = isResourceDiffEditorInput(untypedEditor)
				? [untypedEditor.original.resource, untypedEditor.modified.resource]
				: [resource];
			for (const candidate of resources) {
				if (candidate && await this.isLargerThan(candidate, maxFileSize)) {
					const editorLabel = selectedEditor.editorInfo.label;
					selectedEditor = this.getEditor(resource, DEFAULT_EDITOR_ASSOCIATION.id, editorAssociationType).editor;
					if (!selectedEditor) {
						return ResolvedStatus.NONE;
					}
					conflictingDefault = false;
					this.notificationService.notify({
						severity: Severity.Info,
						message: localize('editorResolver.largeFileFallback', "Opened this file in the Text Editor because it is larger than {0}, the limit for the {1}. Use Reopen Editor With to open it in the {1} anyway.", ByteSize.formatSize(maxFileSize), editorLabel),
						priority: NotificationPriority.SILENT,
					});
					break;
				}
			}
		}

		// If no override we take the selected editor id so that matches works with the isActive check
		untypedEditor.options = { override: selectedEditor.editorInfo.id, ...untypedEditor.options };

		// Check if diff can be created based on prescene of factory function
		if (selectedEditor.editorFactoryObject.createDiffEditorInput === undefined && isResourceDiffEditorInput(untypedEditor)) {
			return ResolvedStatus.NONE;
		}

		const input = await this.doResolveEditor(untypedEditor, group, selectedEditor);
		if (conflictingDefault && input) {
			// Show the conflicting default dialog
			await this.doHandleConflictingDefaults(resource, selectedEditor.editorInfo.label, untypedEditor, input.editor, group);
		}

		if (input) {
			if (input.editor.editorId !== selectedEditor.editorInfo.id) {
				this.logService.warn(`Editor ID Mismatch: ${input.editor.editorId} !== ${selectedEditor.editorInfo.id}. This will cause bugs. Please ensure editorInput.editorId matches the registered id`);
			}
			return { ...input, group };
		}
		return ResolvedStatus.ABORT;
	}

	private isEditorAvailable(editorInfo: RegisteredEditorInfo): boolean {
		return !editorInfo.when || this.contextKeyService.contextMatchesRules(editorInfo.when);
	}

	/** Whether the editor with the given id is registered, but its `when` condition does not hold. */
	private isUnavailableEditor(editorId: string): boolean {
		const editor = this._registeredEditors.find(editor => editor.editorInfo.id === editorId);
		return !!editor && !this.isEditorAvailable(editor.editorInfo);
	}

	private async isLargerThan(resource: URI, maxFileSize: number): Promise<boolean> {
		const model = this.modelService.getModel(resource);
		if (model) {
			// A UTF-8 encoding has at least as many bytes as the text has UTF-16 code units.
			if (model.getValueLength() > maxFileSize) {
				return true;
			}
			return VSBuffer.fromString(model.getValue()).byteLength > maxFileSize;
		}
		if (!await this.fileService.canHandleResource(resource)) {
			return false;
		}
		try {
			const stat = await this.fileService.stat(resource);
			return stat.size !== undefined && stat.size > maxFileSize;
		} catch (error) {
			if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				throw error;
			}
			this.logService.trace('Editor size check: file does not exist yet', resource.toString());
			return false;
		}
	}

	private async doResolveSideBySideEditor(editor: IResourceSideBySideEditorInput, preferredGroup: PreferredGroup | undefined): Promise<ResolvedEditor> {
		const primaryResolvedEditor = await this.resolveEditor(editor.primary, preferredGroup);
		if (!isEditorInputWithOptionsAndGroup(primaryResolvedEditor)) {
			return ResolvedStatus.NONE;
		}
		const secondaryResolvedEditor = await this.resolveEditor(editor.secondary, primaryResolvedEditor.group ?? preferredGroup);
		if (!isEditorInputWithOptionsAndGroup(secondaryResolvedEditor)) {
			return ResolvedStatus.NONE;
		}
		return {
			group: primaryResolvedEditor.group ?? secondaryResolvedEditor.group,
			editor: this.instantiationService.createInstance(SideBySideEditorInput, editor.label, editor.description, secondaryResolvedEditor.editor, primaryResolvedEditor.editor),
			options: editor.options
		};
	}

	bufferChangeEvents(callback: Function): void {
		this._onDidChangeEditorRegistrations.pause();
		try {
			callback();
		} finally {
			this._onDidChangeEditorRegistrations.resume();
		}
	}

	registerEditor(
		globPattern: string | glob.IRelativePattern,
		editorInfo: RegisteredEditorRegistrationInfo,
		options: RegisteredEditorOptions,
		editorFactoryObject: EditorInputFactoryObject
	): IDisposable {
		const registeredEditorInfo = normalizeRegisteredEditorInfo(editorInfo);
		if (registeredEditorInfo.when) {
			const canSupportResource = options.canSupportResource;
			options = {
				...options,
				canSupportResource: resource => this.isEditorAvailable(registeredEditorInfo) && (canSupportResource?.(resource) ?? true),
			};
		}
		let registeredEditor = this._editors.get(globPattern);
		if (registeredEditor === undefined) {
			registeredEditor = new Map<string, RegisteredEditors>();
			this._editors.set(globPattern, registeredEditor);
		}

		let editorsWithId = registeredEditor.get(registeredEditorInfo.id);
		if (editorsWithId === undefined) {
			editorsWithId = [];
		}
		const remove = insert(editorsWithId, {
			globPattern,
			editorInfo: registeredEditorInfo,
			options,
			editorFactoryObject
		});
		registeredEditor.set(registeredEditorInfo.id, editorsWithId);
		this._shouldReFlattenEditors = true;
		this._onDidChangeEditorRegistrations.fire();
		return toDisposable(() => {
			remove();
			if (editorsWithId && editorsWithId.length === 0) {
				registeredEditor?.delete(editorInfo.id);
			}
			this._shouldReFlattenEditors = true;
			this._onDidChangeEditorRegistrations.fire();
		});
	}

	getAssociationsForResource(resource: URI): EditorAssociations {
		return this.getAssociationsForResourceFromSetting(resource, editorsAssociationsSettingId);
	}

	getEditorMatches(resource: URI, options?: IEditorResolverServiceGetEditorMatchesOptions): EditorMatches {
		this._flattenedEditors = this._flattenEditorsMap();
		const patternResource = this.getResourceForPatternMatching(resource);

		const associationType = options?.isDiffEditor ? EditorAssociationType.DiffEditor : EditorAssociationType.Editor;
		const associations = this.getAssociationsForResourceByType(patternResource, associationType);
		const editors = this.findMatchingEditors(resource, associationType, associations, patternResource);
		const selection = this.getDefaultEditorSelection(resource, associationType, false, editors, associations);
		const naturalEditors = this.findMatchingEditors(resource, associationType, [], patternResource);
		const naturalSelection = this.getDefaultEditorSelection(resource, associationType, false, naturalEditors, []);

		const uniqueEditors = distinct(editors, editor => editor.editorInfo.id);
		const defaultEditorId = selection.editor?.editorInfo.id ?? DEFAULT_EDITOR_ASSOCIATION.id;
		const naturalDefaultEditorId = naturalSelection.editor?.editorInfo.id ?? DEFAULT_EDITOR_ASSOCIATION.id;
		const matches = uniqueEditors.map(editor => this.createEditorMatchRule(patternResource, associationType, editor, associations, selection));
		if (!matches.some(match => match.editor.id === DEFAULT_EDITOR_ASSOCIATION.id)
			&& (defaultEditorId === DEFAULT_EDITOR_ASSOCIATION.id || naturalDefaultEditorId === DEFAULT_EDITOR_ASSOCIATION.id)) {
			const defaultEditor = this._registeredEditors.find(editor => editor.editorInfo.id === DEFAULT_EDITOR_ASSOCIATION.id);
			const editorInfo = defaultEditor?.editorInfo ?? {
				id: DEFAULT_EDITOR_ASSOCIATION.id,
				label: DEFAULT_EDITOR_ASSOCIATION.displayName,
				detail: DEFAULT_EDITOR_ASSOCIATION.providerDisplayName,
				priority: toRegisteredEditorPriorityInfo(RegisteredEditorPriority.builtin)
			};
			matches.unshift(Object.freeze({
				editor: editorInfo,
				priority: RegisteredEditorPriority.builtin,
				source: EditorMatchRuleSource.Fallback,
				associationPattern: this.getDefaultAssociationPattern(patternResource)
			}));
		}

		const defaultRuleIndex = matches.findIndex(match => match.editor.id === defaultEditorId);
		const naturalDefaultRuleIndex = matches.findIndex(match => match.editor.id === naturalDefaultEditorId);
		if (defaultRuleIndex === -1 || naturalDefaultRuleIndex === -1) {
			throw new Error('The effective and natural default editors must be matching editors.');
		}

		return new EditorMatches(matches, defaultRuleIndex, naturalDefaultRuleIndex, selection.conflictingDefault);
	}

	/**
	 * Untitled resources without an associated file path have no file name to match editor globs
	 * and associations against. Derive one from the language of their text model so that, for
	 * example, an untitled Markdown document is offered the editors registered for `*.md`. Only
	 * use the result for filename patterns: editors check whether they can actually open the
	 * resource (`canSupportResource`) against the real resource.
	 */
	private getResourceForPatternMatching(resource: URI): URI {
		if (resource.scheme !== Schemas.untitled || extname(resource) || this.untitledTextEditorService.isUntitledWithAssociatedResource(resource)) {
			return resource;
		}
		const languageId = this.modelService.getModel(resource)?.getLanguageId();
		const extension = languageId ? this.languageService.getExtensions(languageId).at(0) : undefined;
		return extension ? resource.with({ path: `${resource.path}${extension}` }) : resource;
	}

	private createEditorMatchRule(patternResource: URI, associationType: EditorAssociationType, editor: RegisteredEditor, associations: EditorAssociations, selection: DefaultEditorSelection): EditorMatchRule {
		const priority = this.getEffectivePriority(editor.editorInfo, associationType);
		if (!selection.editor && editor.editorInfo.id === DEFAULT_EDITOR_ASSOCIATION.id) {
			return {
				editor: editor.editorInfo,
				priority,
				source: EditorMatchRuleSource.Fallback,
				associationPattern: this.getDefaultAssociationPattern(patternResource)
			};
		}

		if (selection.editor?.editorInfo.id === editor.editorInfo.id) {
			if (selection.source === EditorSelectionSource.UserAssociation) {
				return {
					editor: editor.editorInfo,
					priority,
					source: EditorMatchRuleSource.UserAssociation,
					association: selection.association,
					associationPattern: selection.association.filenamePattern ?? this.getDefaultAssociationPattern(patternResource, selection.editor)
				};
			}
			if (selection.source === EditorSelectionSource.EditorPriority) {
				return {
					editor: editor.editorInfo,
					priority,
					source: EditorMatchRuleSource.EditorRegistration,
					globPattern: selection.editor.globPattern,
					associationPattern: this.getDefaultAssociationPattern(patternResource, selection.editor)
				};
			}
		}

		const association = associations.find(association => association.viewType === editor.editorInfo.id);
		if (association && priority !== RegisteredEditorPriority.exclusive) {
			return {
				editor: editor.editorInfo,
				priority,
				source: EditorMatchRuleSource.UserAssociation,
				association,
				associationPattern: association.filenamePattern ?? this.getDefaultAssociationPattern(patternResource, editor)
			};
		}

		return {
			editor: editor.editorInfo,
			priority,
			source: EditorMatchRuleSource.EditorRegistration,
			globPattern: editor.globPattern,
			associationPattern: this.getDefaultAssociationPattern(patternResource, editor)
		};
	}

	private getDefaultAssociationPattern(resource: URI, selectedEditor?: RegisteredEditor): string {
		if (selectedEditor) {
			return typeof selectedEditor.globPattern === 'string' && globMatchesResource(selectedEditor.globPattern, resource)
				? selectedEditor.globPattern
				: `*${extname(resource)}`;
		}

		return `*${extname(resource)}`;
	}

	private getAssociationsForResourceByType(resource: URI, associationType: EditorAssociationType): EditorAssociations {
		if (associationType === EditorAssociationType.Editor) {
			return this.getAssociationsForResource(resource);
		}

		const modeAssociations = this.getAssociationsForResourceFromSetting(resource, diffEditorsAssociationsSettingId);
		if (modeAssociations.length) {
			return modeAssociations;
		}

		return this.getAssociationsForResource(resource)
			.filter(association => !this.isExplicitForAssociationType(association.viewType, associationType));
	}

	/**
	 * Whether the editor requires an association for the given input kind instead of inheriting one
	 * from another input kind.
	 */
	private isExplicitForAssociationType(viewType: string, associationType: EditorAssociationType): boolean {
		const editor = this._registeredEditors.filter(editor => editor.editorInfo.id === viewType).at(0);
		return !!editor && this.getEffectivePriority(editor.editorInfo, associationType) === RegisteredEditorPriority.explicit;
	}

	private getAssociationsForResourceFromSetting(resource: URI, settingId: string): EditorAssociations {
		return this.getMatchingAssociationsForResource(resource, this.getAllUserAssociationsForSetting(settingId));
	}

	private getRawAssociationsForResourceByType(resource: URI, associationType: EditorAssociationType): EditorAssociations {
		if (associationType === EditorAssociationType.Editor) {
			return this.getRawAssociationsForResourceFromSetting(resource, editorsAssociationsSettingId);
		}

		const diffAssociations = this.getRawAssociationsForResourceFromSetting(resource, diffEditorsAssociationsSettingId);
		return diffAssociations.length ? diffAssociations : this.getRawAssociationsForResourceFromSetting(resource, editorsAssociationsSettingId);
	}

	private getRawAssociationsForResourceFromSetting(resource: URI, settingId: string): EditorAssociations {
		return this.getMatchingRawAssociationsForResource(resource, this.getAllUserAssociationsForSetting(settingId));
	}

	private getMatchingAssociationsForResource(resource: URI, associations: EditorAssociations): EditorAssociations {
		const matchingAssociations = this.getMatchingRawAssociationsForResource(resource, associations);
		return matchingAssociations.filter(association => this._registeredEditors.some(editor => editor.editorInfo.id === association.viewType));
	}

	private getMatchingRawAssociationsForResource(resource: URI, associations: EditorAssociations): EditorAssociations {
		const matchingAssociations = associations.filter(association => association.filenamePattern && globMatchesResource(association.filenamePattern, resource));
		// Sort matching associations based on glob length as a longer glob will be more specific
		return matchingAssociations.sort((a, b) => (b.filenamePattern?.length ?? 0) - (a.filenamePattern?.length ?? 0));
	}

	getAllUserAssociations(): EditorAssociations {
		return this.getAllUserAssociationsForSetting(editorsAssociationsSettingId);
	}

	private getAllUserAssociationsForSetting(settingId: string): EditorAssociations {
		const inspectedEditorAssociations = this.configurationService.inspect<{ [fileNamePattern: string]: string }>(settingId) || {};
		return this.mergeEditorAssociationSettings(
			inspectedEditorAssociations.defaultValue ?? {},
			inspectedEditorAssociations.workspaceValue ?? {},
			inspectedEditorAssociations.userValue ?? {}
		);
	}

	private mergeEditorAssociationSettings(
		defaultAssociations: Readonly<Record<string, string>>,
		workspaceAssociations: Readonly<Record<string, string>>,
		userAssociations: Readonly<Record<string, string>>
	): EditorAssociations {
		const rawAssociations: { [fileNamePattern: string]: string } = { ...workspaceAssociations };
		// We want to apply the default associations and user associations on top of the workspace associations but ignore duplicate keys.
		for (const [key, value] of Object.entries({ ...defaultAssociations, ...userAssociations })) {
			if (rawAssociations[key] === undefined) {
				rawAssociations[key] = value;
			}
		}
		const associations = [];
		for (const [key, value] of Object.entries(rawAssociations)) {
			const association: EditorAssociation = {
				filenamePattern: key,
				viewType: value
			};
			associations.push(association);
		}
		return associations;
	}

	/**
	 * Given the nested nature of the editors map, we merge factories of the same glob and id to make it flat
	 * and easier to work with
	 */
	private _flattenEditorsMap() {
		// If we shouldn't be re-flattening (due to lack of update) then return early
		if (!this._shouldReFlattenEditors) {
			return this._flattenedEditors;
		}
		this._shouldReFlattenEditors = false;
		const editors = new Map<string | glob.IRelativePattern, RegisteredEditors>();
		for (const [glob, value] of this._editors) {
			const registeredEditors: RegisteredEditors = [];
			for (const editors of value.values()) {
				let registeredEditor: RegisteredEditor | undefined = undefined;
				// Merge all editors with the same id and glob pattern together
				for (const editor of editors) {
					if (!registeredEditor) {
						registeredEditor = {
							editorInfo: editor.editorInfo,
							globPattern: editor.globPattern,
							options: {},
							editorFactoryObject: {}
						};
					}
					// Merge options and factories
					registeredEditor.options = { ...registeredEditor.options, ...editor.options };
					registeredEditor.editorFactoryObject = { ...registeredEditor.editorFactoryObject, ...editor.editorFactoryObject };
				}
				if (registeredEditor) {
					registeredEditors.push(registeredEditor);
				}
			}
			editors.set(glob, registeredEditors);
		}
		return editors;
	}

	/**
	 * Returns all editors as an array. Possible to contain duplicates
	 */
	private get _registeredEditors(): RegisteredEditors {
		return Array.from(this._flattenedEditors.values()).flat();
	}

	setDefaultEditor(resource: URI, editorID: string, forDiffEditor?: boolean, options?: ISetDefaultEditorOptions): void {
		const settingId = forDiffEditor ? diffEditorsAssociationsSettingId : editorsAssociationsSettingId;
		const associationType = forDiffEditor ? EditorAssociationType.DiffEditor : EditorAssociationType.Editor;
		const matches = this.getEditorMatches(resource, { isDiffEditor: forDiffEditor });
		const currentAssociation = matches.defaultRule.source === EditorMatchRuleSource.UserAssociation ? matches.defaultRule.association : undefined;
		const associationPattern = options?.associationPattern ?? matches.defaultRule.associationPattern;
		const announce = () => this._onWillSetDefaultEditor.fire({ resource, editorId: editorID, forDiffEditor: !!forDiffEditor, source: options?.source });
		if (!options?.associationPattern && editorID === matches.naturalDefaultRule.editor.id) {
			if (currentAssociation && this.getDefaultEditorIdAfterRemovingAssociation(resource, associationType, settingId, associationPattern) === editorID) {
				announce();
				this.removeUserAssociationForSetting(settingId, associationPattern);
				return;
			}
			if (!currentAssociation && matches.defaultRule.editor.id === editorID && !matches.conflictingDefault) {
				return;
			}
		}

		announce();
		this.updateUserAssociationsForSetting(settingId, associationPattern, editorID);
	}

	removeDiffEditorAssociation(resource: URI, filenamePattern: string): void {
		const matchingDiffAssociation = this.getRawAssociationsForResourceFromSetting(resource, diffEditorsAssociationsSettingId)
			.find(association => association.filenamePattern === filenamePattern);
		if (matchingDiffAssociation?.filenamePattern) {
			this.removeUserAssociationForSetting(diffEditorsAssociationsSettingId, matchingDiffAssociation.filenamePattern);
		}
	}

	private updateUserAssociationsForSetting(settingId: string, globPattern: string, editorID: string): void {
		const newSettingObject = this.toEditorAssociationSetting(this.getAllUserAssociationsForSetting(settingId));
		newSettingObject[globPattern] = editorID;
		this.configurationService.updateValue(settingId, newSettingObject);
	}

	private getDefaultEditorIdAfterRemovingAssociation(resource: URI, associationType: EditorAssociationType, settingId: string, globPattern: string): string | undefined {
		const remainingSettingAssociations = this.getAssociationsAfterRemovingAssociation(settingId, globPattern);
		if (!remainingSettingAssociations) {
			return undefined;
		}

		const patternResource = this.getResourceForPatternMatching(resource);
		let associations = this.getMatchingAssociationsForResource(patternResource, remainingSettingAssociations);
		if (associationType === EditorAssociationType.DiffEditor && associations.length === 0) {
			associations = this.getAssociationsForResource(patternResource)
				.filter(association => !this.isExplicitForAssociationType(association.viewType, associationType));
		}

		const editors = this.findMatchingEditors(resource, associationType, associations, patternResource);
		const selection = this.getDefaultEditorSelection(resource, associationType, false, editors, associations);
		return selection.conflictingDefault ? undefined : selection.editor?.editorInfo.id ?? DEFAULT_EDITOR_ASSOCIATION.id;
	}

	private getAssociationsAfterRemovingAssociation(settingId: string, globPattern: string): EditorAssociations | undefined {
		const inspectedAssociations = this.configurationService.inspect<Record<string, string>>(settingId);
		if (!inspectedAssociations) {
			return undefined;
		}

		const explicitUserTargetCount = Number(inspectedAssociations.userRemoteValue !== undefined)
			+ Number(inspectedAssociations.userLocalValue !== undefined);
		const userTargetCount = explicitUserTargetCount || Number(inspectedAssociations.userValue !== undefined);
		const configuredTargetCount = Number(inspectedAssociations.workspaceFolderValue !== undefined)
			+ Number(inspectedAssociations.workspaceValue !== undefined)
			+ userTargetCount
			+ Number(inspectedAssociations.applicationValue !== undefined);
		if (configuredTargetCount !== 1) {
			return undefined;
		}

		const updatedSetting = this.toEditorAssociationSetting(this.getAllUserAssociationsForSetting(settingId), globPattern);
		if (inspectedAssociations.workspaceValue !== undefined) {
			return this.mergeEditorAssociationSettings(
				inspectedAssociations.defaultValue ?? {},
				updatedSetting,
				inspectedAssociations.userValue ?? {}
			);
		}
		if (userTargetCount === 1) {
			return this.mergeEditorAssociationSettings(
				inspectedAssociations.defaultValue ?? {},
				inspectedAssociations.workspaceValue ?? {},
				updatedSetting
			);
		}
		return undefined;
	}

	private removeUserAssociationForSetting(settingId: string, globPattern: string): void {
		const currentAssociations = this.getAllUserAssociationsForSetting(settingId);
		if (!currentAssociations.some(association => association.filenamePattern === globPattern)) {
			return;
		}
		this.configurationService.updateValue(settingId, this.toEditorAssociationSetting(currentAssociations, globPattern));
	}

	private toEditorAssociationSetting(associations: EditorAssociations, excludedPattern?: string): Record<string, string> {
		const settingObject: Record<string, string> = Object.create(null);
		for (const association of associations) {
			if (association.filenamePattern && association.filenamePattern !== excludedPattern) {
				settingObject[association.filenamePattern] = association.viewType;
			}
		}
		return settingObject;
	}

	/**
	 * @param patternResource The resource to match editor filename patterns against, see {@link getResourceForPatternMatching}.
	 */
	private findMatchingEditors(resource: URI, associationType: EditorAssociationType = EditorAssociationType.Editor, userSettings = this.getAssociationsForResourceByType(resource, associationType), patternResource = resource): RegisteredEditor[] {
		// The user setting should be respected even if the editor doesn't specify that resource in package.json
		const matchingEditors: RegisteredEditor[] = [];
		// Then all glob patterns
		for (const [key, editors] of this._flattenedEditors) {
			for (const editor of editors) {
				if (associationType === EditorAssociationType.DiffEditor && !editor.editorFactoryObject.createDiffEditorInput) {
					continue;
				}
				if (associationType === EditorAssociationType.MergeEditor && !editor.editorFactoryObject.createMergeEditorInput) {
					continue;
				}
				if (editor.options?.canSupportResource && !editor.options.canSupportResource(resource)) {
					continue;
				}

				const foundInSettings = userSettings.find(setting => setting.viewType === editor.editorInfo.id);
				if ((foundInSettings && this.getEffectivePriority(editor.editorInfo, associationType) !== RegisteredEditorPriority.exclusive) || globMatchesResource(key, patternResource)) {
					matchingEditors.push(editor);
				}
			}
		}
		// Return the editors sorted by their priority
		return matchingEditors.sort((a, b) => {
			const aPriority = this.getEffectivePriority(a.editorInfo, associationType);
			const bPriority = this.getEffectivePriority(b.editorInfo, associationType);
			// Very crude if priorities match longer glob wins as longer globs are normally more specific
			if (priorityToRank(bPriority) === priorityToRank(aPriority) && typeof b.globPattern === 'string' && typeof a.globPattern === 'string') {
				return b.globPattern.length - a.globPattern.length;
			}
			return priorityToRank(bPriority) - priorityToRank(aPriority);
		});
	}

	public getEditors(resourceOrOptions?: URI | IEditorResolverServiceGetAllEditorsOptions, options?: IEditorResolverServiceGetEditorsOptions): RegisteredEditorInfo[] {
		this._flattenedEditors = this._flattenEditorsMap();

		// By resource
		if (URI.isUri(resourceOrOptions)) {
			const editorMatches = this.getEditorMatches(resourceOrOptions, options);
			if (editorMatches.hasExclusiveMatch) {
				return [];
			}
			const matches = options?.excludeUnconfiguredUniversalOptionalEditors
				? editorMatches.matches.filter(match => !isUnconfiguredUniversalOptionalEditorMatch(match) || match.editor.id === options.currentEditorId)
				: editorMatches.matches;
			return matches.map(match => match.editor);
		}

		// All
		let editors = resourceOrOptions?.excludeExclusiveEditors
			? this._registeredEditors.filter(editor => editor.editorInfo.priority.editor !== RegisteredEditorPriority.exclusive)
			: this._registeredEditors;
		editors = editors.filter(editor => this.isEditorAvailable(editor.editorInfo));
		if (resourceOrOptions?.isDiffEditor) {
			editors = editors.filter(editor => !!editor.editorFactoryObject.createDiffEditorInput);
		}
		if (resourceOrOptions?.untitledResource) {
			const untitledResource = resourceOrOptions.untitledResource;
			editors = editors.filter(editor =>
				(resourceOrOptions.isDiffEditor || !!editor.editorFactoryObject.createUntitledEditorInput)
				&& isGlobPatternApplicableToUntitled(editor.globPattern)
				&& (!editor.options?.canSupportResource || editor.options.canSupportResource(untitledResource))
			);
		}
		return distinct(editors.map(editor => editor.editorInfo), editor => editor.id);
	}

	getBinaryDiffFallbackEditor(resource: URI): string | undefined {
		this._flattenedEditors = this._flattenEditorsMap();

		// `findMatchingEditors(..., DiffEditor)` only keeps editors that provide a diff editor factory
		// and sorts them by their diff priority. It still includes `explicit` editors (they match by glob),
		// which is exactly what we want here: an `explicit` editor opts out of diffs for text files, but is
		// the better choice than the generic binary fallback when the text diff editor cannot render the
		// content. We exclude the built-in default text editor since that is the editor that already
		// failed to render the binary content.
		const editors = this.findMatchingEditors(resource, EditorAssociationType.DiffEditor)
			.filter(editor => editor.editorInfo.id !== DEFAULT_EDITOR_ASSOCIATION.id);
		return editors[0]?.editorInfo.id;
	}

	/**
	 * Given a resource and an editorId selects the best possible editor
	 * @returns The editor and whether there was another default which conflicted with it
	 */
	private getEditor(resource: URI, editorId: string | EditorResolution.EXCLUSIVE_ONLY | undefined, associationType: EditorAssociationType): EditorSelection {
		if (editorId && editorId !== EditorResolution.EXCLUSIVE_ONLY) {
			// Specific id passed in doesn't have to match the resource, it can be anything
			const editor = this.findEditor(resource, associationType, this._registeredEditors, editorId);
			return editor
				? { editor, source: EditorSelectionSource.Requested, conflictingDefault: false }
				: { editor: undefined, source: EditorSelectionSource.None, conflictingDefault: false };
		}

		return this.getDefaultEditorSelection(resource, associationType, editorId === EditorResolution.EXCLUSIVE_ONLY);
	}

	private getDefaultEditorSelection(resource: URI, associationType: EditorAssociationType, exclusiveOnly = false, editors = this.findMatchingEditors(resource, associationType), associationsFromSetting = this.getAssociationsForResourceByType(resource, associationType)): DefaultEditorSelection {
		// We only want minPriority+ if no user defined setting is found, else we won't resolve an editor
		const minPriority = exclusiveOnly ? RegisteredEditorPriority.exclusive : RegisteredEditorPriority.builtin;
		let possibleEditors = editors.filter(editor => priorityToRank(this.getEffectivePriority(editor.editorInfo, associationType)) >= priorityToRank(minPriority) && editor.editorInfo.id !== DEFAULT_EDITOR_ASSOCIATION.id);
		// An association with an unavailable editor falls back to the text editor rather than to another default editor
		const configuredViewType = associationsFromSetting[0] && this.isUnavailableEditor(associationsFromSetting[0].viewType)
			? DEFAULT_EDITOR_ASSOCIATION.id
			: associationsFromSetting[0]?.viewType;
		if (possibleEditors.length === 0) {
			const association = !exclusiveOnly ? associationsFromSetting[0] : undefined;
			const editor = association && configuredViewType ? this.findEditor(resource, associationType, editors, configuredViewType) : undefined;
			return editor && association
				? { editor, source: EditorSelectionSource.UserAssociation, association, conflictingDefault: false }
				: { editor: undefined, source: EditorSelectionSource.None, conflictingDefault: false };
		}
		// If the editor is exclusive we use that, else use the user setting, else we check canSupportResource, else take the viewtype of first possible editor
		const configuredEditor = configuredViewType ? this.findEditor(resource, associationType, editors, configuredViewType) : undefined;
		const exclusiveEditor = this.getEffectivePriority(possibleEditors[0].editorInfo, associationType) === RegisteredEditorPriority.exclusive ? possibleEditors[0] : undefined;
		if (configuredEditor && !exclusiveEditor) {
			return {
				editor: configuredEditor,
				source: EditorSelectionSource.UserAssociation,
				association: associationsFromSetting[0],
				conflictingDefault: false
			};
		}

		const selectedEditor = exclusiveEditor
			?? possibleEditors.find(editor => !editor.options?.canSupportResource || editor.options.canSupportResource(resource))
			?? possibleEditors[0];

		let conflictingDefault = false;

		// Filter out exclusive before we check for conflicts as exclusive editors cannot be manually chosen
		// similar to above, need to check canSupportResource if nothing is exclusive
		possibleEditors = possibleEditors
			.filter(editor => this.getEffectivePriority(editor.editorInfo, associationType) !== RegisteredEditorPriority.exclusive)
			.filter(editor => !editor.options?.canSupportResource || editor.options.canSupportResource(resource));
		if (associationsFromSetting.length === 0 && possibleEditors.length > 1) {
			conflictingDefault = true;
		}

		return {
			editor: selectedEditor,
			source: EditorSelectionSource.EditorPriority,
			conflictingDefault
		};
	}

	private findEditor(resource: URI, associationType: EditorAssociationType, editors: RegisteredEditors, editorId: string): RegisteredEditor | undefined {
		return editors.find(editor => {
			if (associationType === EditorAssociationType.DiffEditor && !editor.editorFactoryObject.createDiffEditorInput) {
				return false;
			}
			if (associationType === EditorAssociationType.MergeEditor && !editor.editorFactoryObject.createMergeEditorInput) {
				return false;
			}
			return editor.editorInfo.id === editorId && (!editor.options?.canSupportResource || editor.options.canSupportResource(resource));
		});
	}

	private getEffectivePriority(editorInfo: RegisteredEditorInfo, associationType: EditorAssociationType): RegisteredEditorPriority {
		switch (associationType) {
			case EditorAssociationType.DiffEditor:
				return editorInfo.priority.diff;
			case EditorAssociationType.MergeEditor:
				return editorInfo.priority.merge;
			default:
				return editorInfo.priority.editor;
		}
	}

	private async doResolveEditor(editor: IUntypedEditorInput, group: IEditorGroup, selectedEditor: RegisteredEditor): Promise<EditorInputWithOptions | undefined> {
		let options = editor.options;
		const resource = EditorResourceAccessor.getCanonicalUri(editor, { supportSideBySide: SideBySideEditor.PRIMARY });
		// If no activation option is provided, populate it.
		if (options && typeof options.activation === 'undefined') {
			options = { ...options, activation: options.preserveFocus ? EditorActivation.RESTORE : undefined };
		}

		// If it's a merge editor we trigger the create merge editor input
		if (isResourceMergeEditorInput(editor)) {
			if (!selectedEditor.editorFactoryObject.createMergeEditorInput) {
				return;
			}
			const inputWithOptions = await selectedEditor.editorFactoryObject.createMergeEditorInput(editor, group);
			return { editor: inputWithOptions.editor, options: inputWithOptions.options ?? options };
		}

		// If it's a diff editor we trigger the create diff editor input
		if (isResourceDiffEditorInput(editor)) {
			if (!selectedEditor.editorFactoryObject.createDiffEditorInput) {
				return;
			}
			const inputWithOptions = await selectedEditor.editorFactoryObject.createDiffEditorInput(editor, group);
			return { editor: inputWithOptions.editor, options: inputWithOptions.options ?? options };
		}

		// If it's a diff list editor we trigger the create diff list editor input
		if (isResourceMultiDiffEditorInput(editor)) {
			if (!selectedEditor.editorFactoryObject.createMultiDiffEditorInput) {
				return;
			}
			const inputWithOptions = await selectedEditor.editorFactoryObject.createMultiDiffEditorInput(editor, group);
			return { editor: inputWithOptions.editor, options: inputWithOptions.options ?? options };
		}

		if (isResourceSideBySideEditorInput(editor)) {
			throw new Error(`Untyped side by side editor input not supported here.`);
		}

		if (isUntitledResourceEditorInput(editor)) {
			if (!selectedEditor.editorFactoryObject.createUntitledEditorInput) {
				return;
			}
			const inputWithOptions = await selectedEditor.editorFactoryObject.createUntitledEditorInput(editor, group);
			return { editor: inputWithOptions.editor, options: inputWithOptions.options ?? options };
		}

		// Should no longer have an undefined resource so lets throw an error if that's somehow the case
		if (resource === undefined) {
			throw new Error(`Undefined resource on non untitled editor input.`);
		}

		// If the editor states it can only be opened once per resource we must close all existing ones except one and move the new one into the group
		const singleEditorPerResource = typeof selectedEditor.options?.singlePerResource === 'function' ? selectedEditor.options.singlePerResource() : selectedEditor.options?.singlePerResource;
		if (singleEditorPerResource) {
			const existingEditors = this.findExistingEditorsForResource(resource, selectedEditor.editorInfo.id);
			if (existingEditors.length) {
				const editor = await this.moveExistingEditorForResource(existingEditors, group);
				if (editor) {
					return { editor, options };
				} else {
					return; // failed to move
				}
			}
		}

		// If no factory is above, return flow back to caller letting them know we could not resolve it
		if (!selectedEditor.editorFactoryObject.createEditorInput) {
			return;
		}

		// Respect options passed back
		const inputWithOptions = await selectedEditor.editorFactoryObject.createEditorInput(editor, group);
		options = inputWithOptions.options ?? options;
		const input = inputWithOptions.editor;

		return { editor: input, options };
	}

	/**
	 * Moves the first existing editor for a resource to the target group unless already opened there.
	 * Additionally will close any other editors that are open for that resource and viewtype besides the first one found
	 * @param resource The resource of the editor
	 * @param viewType the viewtype of the editor
	 * @param targetGroup The group to move it to
	 * @returns The moved editor input or `undefined` if the editor could not be moved
	 */
	private async moveExistingEditorForResource(
		existingEditorsForResource: Array<{ editor: EditorInput; group: IEditorGroup }>,
		targetGroup: IEditorGroup,
	): Promise<EditorInput | undefined> {
		const editorToUse = existingEditorsForResource[0];

		// We should only have one editor but if there are multiple we close the others
		for (const { editor, group } of existingEditorsForResource) {
			if (editor !== editorToUse.editor) {
				const closed = await group.closeEditor(editor);
				if (!closed) {
					return;
				}
			}
		}

		// Move the editor already opened to the target group
		if (targetGroup.id !== editorToUse.group.id) {
			const moved = editorToUse.group.moveEditor(editorToUse.editor, targetGroup);
			if (!moved) {
				return;
			}
		}

		return editorToUse.editor;
	}

	/**
	 * Given a resource and an editorId, returns all editors open for that resource and editorId.
	 * @param resource The resource specified
	 * @param editorId The editorID
	 * @returns A list of editors
	 */
	private findExistingEditorsForResource(
		resource: URI,
		editorId: string,
	): Array<{ editor: EditorInput; group: IEditorGroup }> {
		const out: Array<{ editor: EditorInput; group: IEditorGroup }> = [];
		const orderedGroups = distinct([
			...this.editorGroupService.groups,
		]);

		for (const group of orderedGroups) {
			for (const editor of group.editors) {
				if ((this.uriIdentityService.extUri.isEqual(editor.resource, resource) || this.uriIdentityService.extUri.isEqual(EditorResourceAccessor.getOriginalUri(editor), resource)) && editor.editorId === editorId) {
					out.push({ editor, group });
				}
			}
		}
		return out;
	}

	private async doHandleConflictingDefaults(resource: URI, editorName: string, untypedInput: IUntypedEditorInput, currentEditor: EditorInput, group: IEditorGroup) {
		type StoredChoice = {
			[key: string]: string[];
		};
		const associationType = isResourceDiffEditorInput(untypedInput) ? EditorAssociationType.DiffEditor : isResourceMergeEditorInput(untypedInput) ? EditorAssociationType.MergeEditor : EditorAssociationType.Editor;
		const editors = this.findMatchingEditors(resource, associationType);
		const storedChoices: StoredChoice = JSON.parse(this.storageService.get(EditorResolverService.conflictingDefaultsStorageID, StorageScope.PROFILE, '{}'));
		const globForResource = `*${extname(resource)}`;
		// Writes to the storage service that a choice has been made for the currently installed editors
		const writeCurrentEditorsToStorage = () => {
			storedChoices[globForResource] = [];
			editors.forEach(editor => storedChoices[globForResource].push(editor.editorInfo.id));
			this.storageService.store(EditorResolverService.conflictingDefaultsStorageID, JSON.stringify(storedChoices), StorageScope.PROFILE, StorageTarget.MACHINE);
		};

		// If the user has already made a choice for this editor we don't want to ask them again
		if (storedChoices[globForResource]?.find(editorID => editorID === currentEditor.editorId)) {
			return;
		}

		const handle = this.notificationService.prompt(Severity.Warning,
			localize('editorResolver.conflictingDefaults', 'There are multiple default editors available for the resource.'),
			[{
				label: localize('editorResolver.configureDefault', 'Configure Default'),
				run: () => this.commandService.executeCommand(CONFIGURE_DEFAULT_EDITOR_COMMAND_ID, untypedInput, currentEditor, group.id)
			},
			{
				label: localize('editorResolver.keepDefault', 'Keep {0}', editorName),
				run: writeCurrentEditorsToStorage
			}
			]);
		// If the user pressed X we assume they want to keep the current editor as default
		const onCloseListener = handle.onDidClose(() => {
			writeCurrentEditorsToStorage();
			onCloseListener.dispose();
		});
	}

	private cacheEditors() {
		// Create a set to store glob patterns
		const cacheStorage: Set<string> = new Set<string>();

		// Store just the relative pattern pieces without any path info
		for (const [globPattern, contribPoint] of this._flattenedEditors) {
			const nonOptional = !!contribPoint.find(c => c.editorInfo.priority.editor !== RegisteredEditorPriority.option && c.editorInfo.id !== DEFAULT_EDITOR_ASSOCIATION.id);
			// Don't keep a cache of the optional ones as those wouldn't be opened on start anyways
			if (!nonOptional) {
				continue;
			}
			if (glob.isRelativePattern(globPattern)) {
				cacheStorage.add(`${globPattern.pattern}`);
			} else {
				cacheStorage.add(globPattern);
			}
		}

		// Also store the users settings as those would have to activate on startup as well
		const userAssociations = [
			...this.getAllUserAssociations(),
			...this.getAllUserAssociationsForSetting(diffEditorsAssociationsSettingId)
		];
		for (const association of userAssociations) {
			if (association.filenamePattern) {
				cacheStorage.add(association.filenamePattern);
			}
		}
		this.storageService.store(EditorResolverService.cacheStorageID, JSON.stringify(Array.from(cacheStorage)), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	/**
	 * Checks if a resource matches any user-configured editor association that
	 * points to a non-default editor. This ensures that on first startup (when
	 * the cache is empty), we still wait for extensions to register before
	 * resolving the editor, so that user-configured custom editors are available.
	 */
	private resourceMatchesUserAssociation(resource: URI, associationType: EditorAssociationType): boolean {
		const userAssociations = this.getRawAssociationsForResourceByType(resource, associationType);
		for (const association of userAssociations) {
			if (association.viewType !== DEFAULT_EDITOR_ASSOCIATION.id) {
				return true;
			}
		}
		return false;
	}

	private resourceMatchesCache(resource: URI): boolean {
		if (!this.cache) {
			return false;
		}

		for (const cacheEntry of this.cache) {
			if (globMatchesResource(cacheEntry, resource)) {
				return true;
			}
		}
		return false;
	}
}

registerSingleton(IEditorResolverService, EditorResolverService, InstantiationType.Eager);
